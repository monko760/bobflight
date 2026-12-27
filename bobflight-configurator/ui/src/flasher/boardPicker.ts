// Copyright 2026 Robert Leclercq. SPDX-License-Identifier: Apache-2.0
/**
 * Flasher board picker filtering (Wave 3 Step 6).
 *
 * Pure helpers: MCU family filter (All / F4 / F7 / H7) plus a text search over
 * board display name, board id, manufacturer and MCU. Filtering only changes
 * which <option> elements are listed; it never changes the selected board.
 */
import { catalog, diagnosticProfiles } from "../targets/catalog";

export type McuFamilyFilter = "All" | "F4" | "F7" | "H7";
export const MCU_FAMILY_FILTERS: readonly McuFamilyFilter[] = ["All", "F4", "F7", "H7"];

export interface PickerBoard {
  boardId: string;
  label: string;
  /** Short MCU form, e.g. F405, F722, F745. */
  mcu: string;
  mcuDisplay: string;
}

/** F4 / F7 / H7 from F405, STM32F745, H743 ...; null when the MCU is not recognised. */
export function mcuFamilyOf(mcu: string | null | undefined): Exclude<McuFamilyFilter, "All"> | null {
  const m = /^(?:STM32)?([FH][0-9])/i.exec(String(mcu ?? "").trim());
  if (!m) return null;
  const fam = m[1].toUpperCase();
  return fam === "F4" || fam === "F7" || fam === "H7" ? fam : null;
}

type ManufacturerRow = { id: string; manufacturer?: string | null };

/** Manufacturer from boards/<id>.yaml, carried in the generated catalog. */
export function manufacturerOf(boardId: string): string {
  const rows: ManufacturerRow[] = [
    ...(catalog.boards as unknown as ManufacturerRow[]),
    ...(diagnosticProfiles as unknown as ManufacturerRow[]),
  ];
  const row = rows.find((b) => b.id === boardId);
  return typeof row?.manufacturer === "string" ? row.manufacturer : "";
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "");

export function boardMatchesSearch(board: PickerBoard, query: string, manufacturer = manufacturerOf(board.boardId)): boolean {
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const fields = [board.label, board.boardId, manufacturer, board.mcu, board.mcuDisplay, "STM32" + board.mcu];
  const plain = fields.map((f) => f.toLowerCase());
  const squashed = fields.map(norm);
  // Every word must match some field, literally or ignoring spaces/dashes ("f405 ctr").
  return tokens.every((t) => plain.some((f) => f.includes(t)) || (norm(t) !== "" && squashed.some((f) => f.includes(norm(t)))));
}

export function filterBoards<T extends PickerBoard>(
  boards: readonly T[],
  family: McuFamilyFilter,
  query: string,
  manufacturer: (boardId: string) => string = manufacturerOf,
): T[] {
  return boards.filter((b) => (family === "All" || mcuFamilyOf(b.mcu) === family) && boardMatchesSearch(b, query, manufacturer(b.boardId)));
}

export function familyCounts(boards: readonly PickerBoard[]): Record<McuFamilyFilter, number> {
  const counts: Record<McuFamilyFilter, number> = { All: boards.length, F4: 0, F7: 0, H7: 0 };
  for (const b of boards) {
    const f = mcuFamilyOf(b.mcu);
    if (f) counts[f]++;
  }
  return counts;
}

/**
 * Options to render. The selected board stays listed even when the filter hides it,
 * so the <select> never shows a different board than the one that is selected.
 */
export function pickerOptions<T extends PickerBoard>(
  boards: readonly T[],
  family: McuFamilyFilter,
  query: string,
  selectedId: string,
): { visible: T[]; selectedHidden: boolean } {
  const visible = filterBoards(boards, family, query);
  const selected = boards.find((b) => b.boardId === selectedId);
  if (selected && !visible.some((b) => b.boardId === selectedId)) return { visible: [selected, ...visible], selectedHidden: true };
  return { visible, selectedHidden: false };
}

export function emptyPickerMessage(family: McuFamilyFilter, query: string): string {
  const q = query.trim();
  const fam = family === "All" ? "" : " STM32" + family;
  if (family === "H7" && !q) return "No flashable STM32H7 boards yet: the STM32H743 support is a foundation scaffold, not flight-ready.";
  return "No flashable" + fam + " boards match" + (q ? ' "' + q + '"' : " this filter") + ".";
}
