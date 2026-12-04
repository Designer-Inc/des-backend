// Catalog search helpers. Product names in the demo catalog are English while
// buyers type Ukrainian word forms ("худі", "чашок", "футболки"), so the query
// is split into words, each word is cut to a rough stem, and the stems are
// matched against the product name, the description and the category name.

const UK_ENDINGS = [
  "ями", "ами", "ові", "еві", "ого", "ому", "ими", "іми", "ах", "ях",
  "ам", "ям", "ом", "ем", "ою", "ею", "ий", "ій", "ая", "яя", "ів", "ок", "ек",
  "а", "я", "о", "е", "и", "і", "ї", "у", "ю", "ь"
];

const MIN_STEM = 3;
const MAX_TERMS = 6;

// Characters that break a PostgREST filter value or act as LIKE wildcards.
const UNSAFE = /[\\%_*,()"':.]/g;

export function stemWord(word: string): string {
  const lower = word.toLocaleLowerCase("uk");
  for (const ending of UK_ENDINGS) {
    if (lower.endsWith(ending) && lower.length - ending.length >= MIN_STEM) {
      return lower.slice(0, -ending.length);
    }
  }
  return lower;
}

/** Unique search terms: the whole cleaned query first, then word stems. */
export function searchTerms(query: string): string[] {
  const cleaned = query.replace(UNSAFE, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const terms = new Set<string>([cleaned.toLocaleLowerCase("uk")]);
  for (const word of cleaned.split(" ")) {
    if (word.length >= 2) terms.add(stemWord(word));
  }
  return [...terms].slice(0, MAX_TERMS);
}

/** PostgREST `or` filter over the given columns for every term. */
export function ilikeAny(columns: string[], terms: string[]): string {
  return terms
    .flatMap((term) => columns.map((column) => `${column}.ilike.%${term}%`))
    .join(",");
}

/** Product filter: name or description matches, or the category matched. */
export function productSearchFilter(terms: string[], categoryIds: string[]): string {
  const parts = [ilikeAny(["name", "description"], terms)];
  if (categoryIds.length > 0) {
    parts.push(`category_id.in.(${categoryIds.join(",")})`);
  }
  return parts.join(",");
}
