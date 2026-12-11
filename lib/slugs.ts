/** URL slugs for resorts: lowercase words joined by hyphens (see isSlug in lib/queries.ts). */

/** "Bear's Den & Ski Área" -> "bears-den-and-ski-area". Empty when the name has no letters or digits. */
export function slugify(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '') // accents
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * A slug for every area. An area already stored (matched on sourceId) keeps its slug. A new one takes
 * the first free of its name, its name plus state, then its name plus the first 6 characters of its
 * sourceId; slugs already stored are never reused. New areas are taken in sourceId order, so the
 * result doesn't depend on input order.
 */
export function allocateSlugs(
  areas: { sourceId: string; name: string; state: string }[],
  existing: { slug: string; sourceId: string | null }[],
): Map<string, string> {
  const stored = new Map(existing.flatMap((e) => (e.sourceId ? [[e.sourceId, e.slug] as const] : [])));
  const taken = new Set(existing.map((e) => e.slug));
  const slugs = new Map<string, string>();

  for (const area of [...areas].sort((a, b) => (a.sourceId < b.sourceId ? -1 : a.sourceId > b.sourceId ? 1 : 0))) {
    const kept = stored.get(area.sourceId);
    if (kept) {
      slugs.set(area.sourceId, kept);
      continue;
    }
    const base = slugify(area.name) || 'ski-area';
    const candidates = [base, `${base}-${area.state.toLowerCase()}`, `${base}-${area.sourceId.slice(0, 6)}`];
    const slug = candidates.find((c) => !taken.has(c));
    if (!slug) throw new Error(`No free slug for ${area.name} (${area.sourceId}): ${candidates.join(', ')} are all taken`);
    taken.add(slug);
    slugs.set(area.sourceId, slug);
  }
  return slugs;
}
