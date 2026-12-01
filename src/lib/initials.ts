/** Up to two initials from a staff member's display name, for the avatar in the top bar. */
export function initialsOf(name: string): string {
  const words = name
    .trim()
    .replace(/^(dr|mr|mrs|ms|miss|prof)\.?\s+/i, "")
    .split(/\s+/)
    .filter(Boolean);
  const picked = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return picked.map((word) => (Array.from(word ?? "")[0] ?? "").toLocaleUpperCase()).join("");
}
