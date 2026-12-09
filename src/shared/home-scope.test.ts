import { describe, expect, test } from "vite-plus/test";
import {
  ALL_HOME_SCOPE,
  decodeHomeScope,
  decodeHomeSoloGroup,
  homeScope,
  homeScopeFilter,
  homeScopeFilterKey,
  homeScopeShownMembers,
  homeScopeShowsAll,
  muteHomeScope,
  rememberRecentHomeSolo,
  resolveHomeScope,
  sameHomeScope,
  showInHomeScope,
  soloHomeScope,
  toggleHomeScopeMember,
  toggleHomeScopeSolo,
} from "./home-scope";

const every = ["nodex", "web", "life", null] as const;

describe("Home scope", () => {
  test("showing a place alone releases other solos and keeps other mutes", () => {
    const previous = homeScope(["nodex", "web"], ["life", null]);
    const next = soloHomeScope(previous, "life");

    expect(next).toEqual({ solo: ["life"], muted: [null] });
    expect(homeScopeShownMembers(next, every)).toEqual(["life"]);
  });

  test("adds solos, removes their mutes, and restores the standing mutes after the last solo", () => {
    const previous = homeScope(["nodex"], ["life", null]);
    const group = toggleHomeScopeSolo(previous, "life");
    expect(group).toEqual({ solo: ["nodex", "life"], muted: [null] });
    expect(homeScopeShownMembers(group, every)).toEqual(["nodex", "life"]);

    const solo = toggleHomeScopeSolo(group, "nodex");
    expect(homeScopeShownMembers(solo, every)).toEqual(["life"]);
    const released = toggleHomeScopeSolo(solo, "life");
    expect(homeScopeShownMembers(released, every)).toEqual(["nodex", "web", "life"]);
    expect(homeScopeShowsAll(released)).toBe(false);
  });

  test("muting a solo releases it while keeping other solos", () => {
    const group = homeScope(["nodex", "web"], [null]);
    const muted = muteHomeScope(group, "nodex", every);

    expect(muted).toEqual({ solo: ["web"], muted: [null, "nodex"] });
    expect(homeScopeShownMembers(muted, every)).toEqual(["web"]);
    expect(homeScopeShownMembers(muteHomeScope(muted, "web", every), every)).toEqual(["life"]);
  });

  test("keeps the last place in view when muting it would leave Home empty", () => {
    const lastVisible = homeScope([], ["web", "life", null]);
    const lastSoloed = soloHomeScope(lastVisible, "nodex");

    for (const scope of [lastVisible, lastSoloed]) {
      expect(muteHomeScope(scope, "nodex", every)).toBe(scope);
    }
    expect(toggleHomeScopeMember(lastVisible, "nodex", every)).toBe(lastVisible);
  });

  test("toggling visibility edits mutes or solos according to the active layer", () => {
    const muted = toggleHomeScopeMember(ALL_HOME_SCOPE, "web", every);
    expect(muted).toEqual({ solo: [], muted: ["web"] });
    expect(toggleHomeScopeMember(muted, "web", every)).toBe(ALL_HOME_SCOPE);

    const solo = soloHomeScope(muted, "nodex");
    const group = toggleHomeScopeMember(solo, null, every);
    expect(group).toEqual({ solo: ["nodex", null], muted: ["web"] });
    expect(toggleHomeScopeMember(group, "nodex", every)).toEqual({
      solo: [null],
      muted: ["web"],
    });
  });

  test("showing a muted place during a solo adds it, then clears solos once every place shows", () => {
    const group = showInHomeScope(homeScope(["nodex", "web"], ["life"]), "life", every);
    expect(group).toEqual({ solo: ["nodex", "web", "life"], muted: [] });
    expect(showInHomeScope(group, null, every)).toBe(ALL_HOME_SCOPE);
  });

  test("reads the active layer with stable keys for the same places", () => {
    const solo = homeScope(["web", null, "nodex"], ["life"]);
    const reordered = homeScope(["nodex", "web", null]);
    const mutes = homeScope([], ["web", "nodex", null]);
    const chosen = homeScopeFilter(solo);
    const except = homeScopeFilter(mutes);

    expect(homeScopeFilter(ALL_HOME_SCOPE)).toEqual({ kind: "all" });
    expect(chosen).toEqual({ kind: "chosen", projectIds: ["nodex", "web"], projectless: true });
    expect(except).toEqual({ kind: "except", projectIds: ["nodex", "web"], projectless: true });
    expect(homeScopeFilterKey(chosen)).toBe(homeScopeFilterKey(homeScopeFilter(reordered)));
    expect(homeScopeFilterKey(chosen)).not.toBe(homeScopeFilterKey(except));
    expect(sameHomeScope(solo, reordered)).toBe(false);
  });

  test("keeps project IDs containing separator characters distinct in scope and read keys", () => {
    const compound = homeScope(["a|b", "~projectless"]);
    const separate = homeScope(["a", "b", null]);

    expect(homeScopeFilterKey(homeScopeFilter(compound))).not.toBe(
      homeScopeFilterKey(homeScopeFilter(separate)),
    );
    expect(sameHomeScope(compound, separate)).toBe(false);
  });

  test("drops unlisted Projects from both layers until they return", () => {
    const stored = homeScope(["missing-solo"], ["web", "missing-mute", null]);
    const resolved = resolveHomeScope(stored, new Set(["nodex", "web"]));

    expect(resolved).toEqual({ solo: [], muted: ["web", null] });
    expect(homeScopeShownMembers(resolved, every)).toEqual(["nodex", "life"]);
    expect(resolveHomeScope(stored, new Set(["missing-solo", "web", "missing-mute"]))).toBe(stored);
  });

  test("decodes legacy selections and restores disjoint layers", () => {
    expect(decodeHomeScope({ kind: "all" })).toBe(ALL_HOME_SCOPE);
    expect(
      decodeHomeScope({ kind: "chosen", projectIds: ["nodex", 3, "nodex"], projectless: true }),
    ).toEqual({ solo: ["nodex", null], muted: [] });
    expect(decodeHomeScope({ solo: ["web"], muted: ["web", null, null] })).toEqual({
      solo: ["web"],
      muted: [null],
    });
    expect(decodeHomeScope({ kind: "invalid" })).toBeNull();
  });

  test("remembers three distinct multi-place solo groups without their mutes", () => {
    const first = rememberRecentHomeSolo([], homeScope(["nodex", "web"], ["life"]));
    expect(rememberRecentHomeSolo(first, homeScope([], ["web"]))).toBe(first);
    expect(rememberRecentHomeSolo(first, homeScope(["nodex"]))).toBe(first);

    const newer = rememberRecentHomeSolo(first, homeScope(["life", null]));
    const third = rememberRecentHomeSolo(newer, homeScope(["a", "b"]));
    const fourth = rememberRecentHomeSolo(third, homeScope(["c", "d"]));
    expect(fourth).toEqual([
      ["c", "d"],
      ["a", "b"],
      ["life", null],
    ]);
    expect(rememberRecentHomeSolo(newer, homeScope(["web", "nodex"]))).toEqual([
      ["web", "nodex"],
      ["life", null],
    ]);
    expect(decodeHomeSoloGroup([null, 3, "life", null])).toEqual([null, "life"]);
    expect(decodeHomeSoloGroup(["web", "web"])).toBeNull();
    expect(
      decodeHomeSoloGroup({ kind: "chosen", projectIds: ["life"], projectless: true }),
    ).toEqual(["life", null]);
  });
});
