import { describe, expect, it } from "vitest";
import { ilikeAny, productSearchFilter, searchTerms, stemWord } from "./search";

describe("stemWord", () => {
  it.each([
    ["худі", "худ"],
    ["чашок", "чаш"],
    ["чашки", "чашк"],
    ["футболок", "футбол"],
    ["футболки", "футболк"],
    ["постери", "постер"],
    ["Одяг", "одяг"]
  ])("%s -> %s", (word, stem) => {
    expect(stemWord(word)).toBe(stem);
  });

  it("keeps at least three letters of a short word", () => {
    expect(stemWord("чай")).toBe("чай");
    expect(stemWord("mug")).toBe("mug");
  });
});

describe("searchTerms", () => {
  it("keeps the whole query and adds word stems", () => {
    expect(searchTerms("Чорні футболки")).toEqual(["чорні футболки", "чорн", "футболк"]);
  });

  it("drops characters that would break a PostgREST filter", () => {
    expect(searchTerms('a,b) or(%_"x')).toEqual(["a b or x", "or"]);
  });

  it("returns nothing for a query of punctuation only", () => {
    expect(searchTerms("%%,,()")).toEqual([]);
  });
});

describe("filters", () => {
  it("matches every term in each column", () => {
    expect(ilikeAny(["name", "description"], ["худі", "худ"])).toBe(
      "name.ilike.%худі%,description.ilike.%худі%,name.ilike.%худ%,description.ilike.%худ%"
    );
  });

  it("adds matching categories to the product filter", () => {
    expect(productSearchFilter(["одяг"], ["c1", "c2"])).toBe(
      "name.ilike.%одяг%,description.ilike.%одяг%,category_id.in.(c1,c2)"
    );
  });
});
