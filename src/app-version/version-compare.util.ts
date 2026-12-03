/** Compare des versions marketing `major.minor.patch` (parties non numériques ignorées). */
export function parseVersionParts(raw: string): number[] {
  const cleaned = String(raw ?? "")
    .trim()
    .split("+")[0]
    .split("-")[0]
    .trim();
  const parts = cleaned.split(".").map((p) => {
    const n = Number.parseInt(p.replace(/[^\d]/g, ""), 10);
    return Number.isFinite(n) ? n : 0;
  });
  while (parts.length < 3) parts.push(0);
  return parts.slice(0, 3);
}

/** -1 si a < b, 0 si égal, 1 si a > b */
export function compareVersions(a: string, b: string): number {
  const pa = parseVersionParts(a);
  const pb = parseVersionParts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return 0;
}

export function parseBuildNumber(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? Math.trunc(raw) : null;
  }
  const fromPlus = String(raw).split("+")[1];
  const candidate = fromPlus ?? String(raw);
  const n = Number.parseInt(candidate.replace(/[^\d]/g, ""), 10);
  return Number.isFinite(n) ? n : null;
}
