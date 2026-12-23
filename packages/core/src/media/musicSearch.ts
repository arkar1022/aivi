// Searches archive.org for a Creative Commons-licensed music track matching a
// mood/genre query, and downloads the matched item's audio bytes.
//
// License filter: archive.org's `licenseurl` field names the exact CC
// license (e.g. ".../by-nc-sa/4.0/", ".../publicdomain/zero/1.0/"). We only
// want licenses that permit commercial reuse without attribution-share-alike
// derivative restrictions that would block adapting the track, so we
// explicitly allow CC0, CC-BY and CC-BY-SA and reject everything else,
// including any unrecognized or malformed license-URL shape.

const SEARCH_URL = "https://archive.org/advancedsearch.php";
const METADATA_URL = "https://archive.org/metadata";
const DOWNLOAD_URL = "https://archive.org/download";

export interface TrackMatch {
  identifier: string;
  title: string;
  artist: string;
  licenseUrl: string;
}

interface AdvancedSearchDoc {
  identifier?: string;
  title?: string;
  creator?: string | string[];
  licenseurl?: string;
}

interface AdvancedSearchResponse {
  response?: {
    docs?: AdvancedSearchDoc[];
  };
}

interface MetadataFile {
  name?: string;
  format?: string;
}

interface MetadataResponse {
  files?: MetadataFile[];
}

// Only three in-scope categories qualify: CC-BY (`/licenses/by/`), CC-BY-SA
// (`/licenses/by-sa/`) and CC0 (`/publicdomain/zero/`). This is an allowlist,
// not an nc/nd denylist: any other `/licenses/<slug>/` shape (e.g. by-nc-sa,
// by-nd) and any URL that is neither a `/licenses/` nor a `/publicdomain/zero/`
// URL fails closed (returns false), never fails open.
function isQualifyingLicense(licenseUrl: string | undefined): licenseUrl is string {
  if (!licenseUrl) return false;
  const lower = licenseUrl.toLowerCase();
  if (lower.includes("/publicdomain/zero/")) return true;
  const slug = lower.split("/licenses/")[1]?.split("/")[0];
  return slug === "by" || slug === "by-sa";
}

function firstCreator(creator: string | string[] | undefined): string {
  if (!creator) return "";
  return Array.isArray(creator) ? (creator[0] ?? "") : creator;
}

// archive.org's advancedsearch parses `q` as a query expression, not a plain
// phrase -- a bare "and" inside it is parsed as the boolean operator, so a
// query like "serene and solemn religious epic" splits into fragments that
// jointly match nothing (confirmed live: 0 results), while "epic orchestral"
// alone returns thousands. The director LLM's mood_genre text is meant to be
// a short tag (prompt example: "gentle acoustic folk") but isn't guaranteed
// to stay that terse, so this strips stopwords/conjunctions and keeps only
// the first few content words as a fallback query, independent of the exact
// prompt wording.
const STOPWORDS = new Set([
  "and", "or", "the", "a", "an", "of", "with", "for", "in", "on", "to",
]);

function simplifyQuery(query: string): string {
  const words = query
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && !STOPWORDS.has(w));
  return words.slice(0, 3).join(" ");
}

async function runSearch(query: string): Promise<AdvancedSearchDoc[] | null> {
  const url = new URL(SEARCH_URL);
  url.searchParams.set("q", `${query} AND licenseurl:(*creativecommons*)`);
  url.searchParams.append("fl[]", "identifier");
  url.searchParams.append("fl[]", "title");
  url.searchParams.append("fl[]", "creator");
  url.searchParams.append("fl[]", "licenseurl");
  url.searchParams.set("rows", "50");
  url.searchParams.set("output", "json");

  const res = await fetch(url.toString());
  if (!res.ok) return null;

  const data = (await res.json()) as AdvancedSearchResponse;
  return data.response?.docs ?? [];
}

function qualifying(docs: AdvancedSearchDoc[], limit: number): TrackMatch[] {
  const out: TrackMatch[] = [];
  for (const doc of docs) {
    if (!doc.identifier || !isQualifyingLicense(doc.licenseurl)) continue;
    out.push({
      identifier: doc.identifier,
      title: doc.title ?? "",
      artist: firstCreator(doc.creator),
      licenseUrl: doc.licenseurl,
    });
    if (out.length >= limit) break;
  }
  return out;
}

// Returns up to `limit` CC0/CC-BY/CC-BY-SA qualifying matches for `query`,
// or [] when nothing qualifies or the request itself fails. Never throws, so
// callers can degrade gracefully (e.g. skip background music) rather than
// fail the whole job over a flaky third-party search. Retries once with a
// simplified query (stopwords stripped, capped to 3 words) when the original
// phrase returns zero documents at all -- a different failure mode than
// "found docs, none had a qualifying license", which never retries, since a
// broader query would only dilute an already-real license mismatch.
//
// Returns several candidates, not just the first, because archive.org hosts
// every media type under one license field -- a qualifying license and a
// keyword match say nothing about whether the item is actually audio (a
// mood query has coincidentally matched a Zelda gameplay video and a 3D
// print file in production). The caller should try each until one actually
// downloads as playable audio, rather than giving up on the whole cue after
// the first candidate turns out not to be audio at all.
export async function searchTrackCandidates(query: string, limit = 5): Promise<TrackMatch[]> {
  try {
    const docs = await runSearch(query);
    if (docs === null) return [];
    if (docs.length > 0) {
      const matches = qualifying(docs, limit);
      if (matches.length > 0) return matches;
    }

    const simplified = simplifyQuery(query);
    if (!simplified || simplified === query.toLowerCase().trim()) return [];

    const fallbackDocs = await runSearch(simplified);
    if (fallbackDocs === null) return [];
    return qualifying(fallbackDocs, limit);
  } catch {
    return [];
  }
}

// Convenience wrapper over `searchTrackCandidates` for callers that only
// want the single best match.
export async function searchTrack(query: string): Promise<TrackMatch | null> {
  const candidates = await searchTrackCandidates(query, 1);
  return candidates[0] ?? null;
}

// Looks up the item's file manifest to find a playable audio file (preferring
// mp3), then downloads its bytes.
export async function downloadTrack(identifier: string): Promise<Buffer> {
  const metadataRes = await fetch(`${METADATA_URL}/${encodeURIComponent(identifier)}`);
  if (!metadataRes.ok) {
    throw new Error(`archive.org metadata request failed: ${metadataRes.status}`);
  }

  const metadata = (await metadataRes.json()) as MetadataResponse;
  const files = metadata.files ?? [];
  const audioFile =
    files.find((file) => file.format === "VBR MP3" || file.name?.toLowerCase().endsWith(".mp3")) ??
    files.find((file) => file.format === "Flac" || file.name?.toLowerCase().endsWith(".flac")) ??
    files.find((file) => file.format === "WAVE" || file.name?.toLowerCase().endsWith(".wav"));

  if (!audioFile?.name) {
    throw new Error(`no audio file found for archive.org identifier "${identifier}"`);
  }

  const fileRes = await fetch(`${DOWNLOAD_URL}/${encodeURIComponent(identifier)}/${encodeURIComponent(audioFile.name)}`);
  if (!fileRes.ok) {
    throw new Error(`archive.org download request failed: ${fileRes.status}`);
  }

  const arrayBuffer = await fileRes.arrayBuffer();
  return Buffer.from(arrayBuffer);
}
