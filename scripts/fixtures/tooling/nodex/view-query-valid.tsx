import { skipToken, useQuery, type QueryFunctionContext } from "@tanstack/react-query";

declare function readRecord(id: string): Promise<string>;
type RecordKey = readonly ["record", string];

function read({ queryKey: [, id] }: QueryFunctionContext<RecordKey>) {
  return readRecord(id);
}

export function SafeViewQueryFixture({ id }: { id: string }) {
  const queryKey: RecordKey = ["record", id];
  useQuery({ queryKey, queryFn: id ? read : skipToken });
  return null;
}
