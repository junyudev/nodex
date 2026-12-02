import { describe, expect, it } from "vitest";

import {
  ALL_HOME_SCOPE,
  chosenHomeScope,
  decodeHomeScope,
  homeScopeIncludes,
  homeScopeSingleProjectId,
  rememberRecentHomeScope,
  resolveHomeScope,
  sameHomeScope,
  toggleHomeScopeMember,
} from "./home-scope";

describe("Home scope", () => {
  it("grows from every Project into a chosen set and returns to every Project when emptied", () => {
    const nodex = toggleHomeScopeMember(ALL_HOME_SCOPE, "nodex");
    expect(homeScopeSingleProjectId(nodex)).toBe("nodex");
    const both = toggleHomeScopeMember(nodex, null);
    expect(homeScopeIncludes(both, null)).toBe(true);
    expect(homeScopeIncludes(both, "life")).toBe(false);
    expect(homeScopeSingleProjectId(both)).toBeNull();
    expect(toggleHomeScopeMember(toggleHomeScopeMember(both, "nodex"), null)).toEqual(
      ALL_HOME_SCOPE,
    );
  });

  it("shows only listed Projects without forgetting the stored ones", () => {
    const stored = chosenHomeScope(["nodex", "gone"]);
    expect(resolveHomeScope(stored, new Set(["nodex"]))).toEqual(chosenHomeScope(["nodex"]));
    expect(resolveHomeScope(chosenHomeScope(["gone"]), new Set(["nodex"]))).toEqual(ALL_HOME_SCOPE);
    expect(resolveHomeScope(chosenHomeScope(["gone", null]), new Set())).toEqual(
      chosenHomeScope([null]),
    );
  });

  it("remembers recent scopes of several places, most recent first and without repeats", () => {
    const work = chosenHomeScope(["nodex", "wordov"]);
    const personal = chosenHomeScope(["life", null]);
    let recent = rememberRecentHomeScope([], work);
    recent = rememberRecentHomeScope(recent, chosenHomeScope(["life"]));
    recent = rememberRecentHomeScope(recent, personal);
    recent = rememberRecentHomeScope(recent, chosenHomeScope(["wordov", "nodex"]));
    expect(recent).toHaveLength(2);
    expect(sameHomeScope(recent[0]!, work)).toBe(true);
    expect(sameHomeScope(recent[1]!, personal)).toBe(true);
  });

  it("decodes stored scopes and rejects malformed ones", () => {
    expect(
      decodeHomeScope({ kind: "chosen", projectIds: ["a", 3, "a"], projectless: true }),
    ).toEqual(chosenHomeScope(["a", null]));
    expect(decodeHomeScope({ kind: "chosen", projectIds: [] })).toEqual(ALL_HOME_SCOPE);
    expect(decodeHomeScope("nodex")).toBeNull();
  });
});
