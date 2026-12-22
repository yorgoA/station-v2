import { fetchAll } from "../supabase/fetch-all";

/** Small helpers shared by everything that reads the figures of /today and of the manager home. */

type QueryPage<Row> = { data: Row[] | null; error: { message: string } | null };

/** Every row of a list (see fetchAll); a failed read becomes an error naming what was being read. */
export async function readAll<Row>(
  what: string,
  page: (from: number, to: number) => PromiseLike<QueryPage<Row>>
): Promise<Row[]> {
  const { data, error } = await fetchAll(page);
  if (error) throw new Error(`Summary: reading ${what} failed: ${error.message}`);
  return data ?? [];
}

export function unwrap<Row>(what: string, result: QueryPage<Row>): Row[] {
  if (result.error) throw new Error(`Summary: reading ${what} failed: ${result.error.message}`);
  return result.data ?? [];
}

/** A joined row arrives as an object, or as a one-item list, depending on the relation. */
export type Joined<T> = T | T[] | null;

export function joined<T>(node: Joined<T>): T | null {
  return Array.isArray(node) ? (node[0] ?? null) : node;
}

export type Amount = number | string | null;

export type RegionRow = { id: string; code: string; name: string };

export function num(value: Amount): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

/** Sums of 2-decimal amounts pick up float dust (0.1 + 0.2); trim it once, at the end. */
export function money(value: number): number {
  return Math.round(value * 100) / 100;
}
