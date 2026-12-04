import type { Variant } from "./workout";

function isUnilateralCable(variant: Variant) {
  const name = variant.exercise
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
  return (
    name === "triceps unilateral" &&
    ["cabo", "cabo/polia"].includes(variant.equipment.toLowerCase().trim())
  );
}

/** Normalize display labels while retaining every stored exercise ID. */
export function normalizeCatalog(catalog: Variant[]): Variant[] {
  return catalog.map((variant) => {
    const normalized =
      variant.muscle_group === "Ombro"
        ? { ...variant, muscle_group: "Ombros" }
        : variant;
    return isUnilateralCable(normalized)
      ? { ...normalized, equipment: "Cabo/polia" }
      : normalized;
  });
}

export function variantKey(variant: Variant): string {
  return isUnilateralCable(variant)
    ? JSON.stringify([
        "triceps-unilateral-cabo",
        variant.muscle_group,
        variant.load_basis,
        variant.location,
        variant.tracking,
        variant.supports_distance,
      ])
    : variant.id;
}

export function catalogChoices(catalog: Variant[]): Variant[] {
  const choices = new Map<string, Variant>();
  for (const variant of catalog) {
    const key = variantKey(variant);
    if (!choices.has(key)) choices.set(key, variant);
  }
  return [...choices.values()];
}
