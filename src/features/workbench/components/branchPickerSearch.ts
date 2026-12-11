export function branchPickerSearch(query: string) {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return (...labels: string[]) => {
    if (!terms.length) return true;
    const candidates = labels.map((label) => label.toLowerCase());
    return terms.every((term) => candidates.some((label) => label.includes(term)));
  };
}
