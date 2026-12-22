const PAGE_SIZE = 1000;

type Page<Row, Err> = { data: Row[] | null; error: Err | null };

/**
 * Supabase silently returns at most 1,000 rows per request. This reads every
 * page. `page` must build a fresh query each time, with a unique, stable order
 * (usually by id) so that no row is skipped or repeated between pages.
 */
export async function fetchAll<Row, Err>(
  page: (from: number, to: number) => PromiseLike<Page<Row, Err>>
): Promise<Page<Row, Err>> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await page(from, from + PAGE_SIZE - 1);
    if (error) return { data: null, error };
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE_SIZE) return { data: rows, error: null };
  }
}
