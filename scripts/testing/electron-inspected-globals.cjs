/**
 * Playwright evaluates in Main through the inspector, which can interrupt a builtin that is still
 * loading. Reading Node's lazy `performance` global while `perf_hooks` loads leaves it undefined for
 * the rest of the process, and Undici then cannot initialize Headers, Request or fetch. Resolve it
 * before the first evaluation.
 */
void globalThis.performance;
