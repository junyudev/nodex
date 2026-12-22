import type * as Generated from "./_generated/meta.gen.ts";

export * from "./_generated/meta.gen.ts";

/** Drops the open extension index so named fields can be replaced. */
type Declared<T> = { [K in keyof T as string extends K ? never : K]: T[K] };
type Replace<T, Fields> = Omit<Declared<T>, keyof Fields> & Fields;

type Params = Generated.ClientRequestParamsByMethod;
type Responses = Generated.ClientRequestResponsesByMethod;

type ImageDeferringMethod = "thread/turns/list" | "thread/items/list" | "thread/items/read";
type ThreadItem = Responses["thread/read"]["thread"]["turns"][number]["items"][number];
type WithInlineEntries<Page extends { readonly data: ReadonlyArray<unknown> }> = Replace<
  Page,
  {
    readonly data: ReadonlyArray<Replace<Page["data"][number], { readonly item: ThreadItem }>>;
  }
>;

/**
 * Nodex reads history with its images inline, so these requests cannot set `deferImages`. The
 * server then returns ordinary Thread items, never the image references its shared response
 * schema also admits. A consumer of deferred images starts by changing this contract.
 */
export type ClientRequestParamsByMethod = {
  readonly [M in keyof Params]: M extends ImageDeferringMethod
    ? Params[M] & { readonly deferImages?: never }
    : Params[M];
};

export type ClientRequestResponsesByMethod = Omit<Responses, ImageDeferringMethod> & {
  readonly "thread/turns/list": Replace<
    Responses["thread/turns/list"],
    {
      readonly data: ReadonlyArray<
        Replace<
          Responses["thread/turns/list"]["data"][number],
          { readonly items: ReadonlyArray<ThreadItem> }
        >
      >;
    }
  >;
  readonly "thread/items/list": WithInlineEntries<Responses["thread/items/list"]>;
  readonly "thread/items/read": WithInlineEntries<Responses["thread/items/read"]>;
};
