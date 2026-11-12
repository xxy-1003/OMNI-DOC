/**
 * Resolve a user-supplied ID (exact or unique prefix) against a list of items.
 *
 * Returns the full matched ID on success, or a descriptive error on failure:
 * - Not found
 * - Ambiguous prefix (multiple matches)
 */
export function resolveId<T extends { id: string }>(
  items: T[],
  input: string,
  label: string // e.g. "Block", "Relationship"
): { ok: true; id: string } | { ok: false; error: string } {
  if (!input) {
    return {
      ok: false,
      error: `${label} ID cannot be empty. Run 'list ${label.toLowerCase()}s' to see IDs.`,
    };
  }

  // Exact match first
  if (items.some((item) => item.id === input)) {
    return { ok: true, id: input };
  }

  // Prefix match
  const matches = items.filter((item) => item.id.startsWith(input));
  if (matches.length === 0) {
    return {
      ok: false,
      error: `${label} "${input}" not found. Run 'list ${label.toLowerCase()}s' to see IDs.`,
    };
  }
  if (matches.length > 1) {
    const ids = matches.map((m) => m.id.slice(0, 12)).join(", ");
    return {
      ok: false,
      error: `Prefix "${input}" is ambiguous — matches ${matches.length} ${label.toLowerCase()}s: ${ids}… Use more characters.`,
    };
  }
  return { ok: true, id: matches[0].id };
}
