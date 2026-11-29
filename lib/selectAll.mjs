// كل صفوف جدول على صفحات: Supabase/PostgREST يرجّع 1000 صف كحد أقصى للطلب الواحد (max-rows)،
// فطلب واحد بلا ترقيم يقطع البيانات بصمت عند 1000.
export const PAGE_ROWS = 1000;

export async function selectAllRows(client, table, orderCol, { pageSize = PAGE_ROWS, maxPages = 500 } = {}) {
  const byId = new Map();
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const { data, error } = await client.from(table).select("*")
      .order(orderCol, { ascending: false }).order("id", { ascending: false })
      .range(from, from + pageSize - 1);
    if (error) throw error;
    for (const r of data || []) byId.set(String(r.id), r); // لا تكرار لو أُضيف صف أثناء التحميل
    if (!data || data.length < pageSize) break;
  }
  return [...byId.values()];
}
