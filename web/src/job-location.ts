// Largest incorporated U.S. cities in the Census Bureau's Vintage 2025 estimates.
export const MAJOR_CITIES = [
  { id: "nyc", label: "New York City, NY", state: "NY", names: "new[ -]york(?:[ -]city)?|nyc|manhattan|brooklyn|queens|the bronx|bronx|staten[ -]island" },
  { id: "los-angeles", label: "Los Angeles, CA", state: "CA", names: "los[ -]angeles" },
  { id: "chicago", label: "Chicago, IL", state: "IL", names: "chicago" },
  { id: "houston", label: "Houston, TX", state: "TX", names: "houston" },
  { id: "phoenix", label: "Phoenix, AZ", state: "AZ", names: "phoenix" },
  { id: "philadelphia", label: "Philadelphia, PA", state: "PA", names: "philadelphia|philly" },
  { id: "san-antonio", label: "San Antonio, TX", state: "TX", names: "san[ -]antonio" },
  { id: "san-diego", label: "San Diego, CA", state: "CA", names: "san[ -]diego" },
  { id: "dallas", label: "Dallas, TX", state: "TX", names: "dallas|dfw" },
  { id: "fort-worth", label: "Fort Worth, TX", state: "TX", names: "(?:fort|ft\\.?)[ -]worth|dfw" },
].map((city) => ({ ...city, pattern: new RegExp(`\\b(?:${city.names})\\b`, "gi") }));

/** A "home area" filter from a list of place names (HOME_AREA_CITIES in .env), or null when none is set. */
export function homePattern(names: string[]): RegExp | null {
  const parts = names.map((name) => name.trim()).filter(Boolean).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return parts.length ? new RegExp(`\\b(?:${parts.join("|")})\\b`, "i") : null;
}
const HOME = homePattern(typeof __SITE__ === "undefined" ? [] : __SITE__.homeCities);
const REMOTE = /\bremote\b/i;
const STATES = new Set("AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "));

type Location = { location?: string | null; locations?: string[]; workplace?: string | null };
export function matchesJobLocation(place: string, job: Location, savedPlace = "", home: RegExp | null = HOME) {
  const locations = [job.location ?? "", ...(job.locations ?? [])];
  if (place === "home") return !!home && locations.some((location) => home.test(location));
  if (place === "remote") return locations.some((location) => REMOTE.test(location)) || REMOTE.test(job.workplace ?? "");
  if (place === "saved") {
    const words = savedPlace.toLowerCase().split(/\s+/).filter(Boolean);
    return locations.some((location) => words.every((word) => location.toLowerCase().includes(word)));
  }
  const city = MAJOR_CITIES.find(({ id }) => id === place);
  if (!city) return true;
  return locations.some((location) => [...location.matchAll(city.pattern)].some((match) => {
    const after = location.slice(match.index + match[0].length);
    const state = after.match(/^\s*,\s*([A-Z]{2})\b/i)?.[1]?.toUpperCase();
    return !state || !STATES.has(state) || city.state === state;
  }));
}
