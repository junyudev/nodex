import { useQuery as useCachedQuery, useQueries } from "@tanstack/react-query";

declare function readRecord(id: string): Promise<string>;

export function ViewQueryRetentionFixture({ id }: { id: string }) {
  const view = { id };
  const read = () => readRecord(id);
  useCachedQuery({ queryKey: ["record", id], queryFn: read, meta: view });
  useQueries({
    queries: [id].map((key) => ({
      queryKey: ["other-record", key],
      queryFn: () => readRecord(key),
    })),
  });
  return null;
}
