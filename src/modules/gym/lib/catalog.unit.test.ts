import { describe, expect, it } from "vitest";
import { catalogChoices, normalizeCatalog, variantKey } from "./catalog";
import type { Variant } from "./workout";

describe("machine curl aliases", () => {
  const old: Variant = {
    id: "old-curl",
    exercise: "Bíceps",
    muscle_group: "Bíceps",
    equipment: "Máquina",
    load_basis: "total",
    location: "",
    tracking: "strength",
    supports_distance: false,
  };
  it("combines old and new names while preserving historical IDs", () => {
    const current = { ...old, id: "new-curl", exercise: "Bíceps máquina" };
    const normalized = normalizeCatalog([old, current]);
    expect(normalized.map((variant) => variant.id)).toEqual([
      old.id,
      current.id,
    ]);
    expect(normalized.map((variant) => variant.exercise)).toEqual([
      "Bíceps máquina",
      "Bíceps máquina",
    ]);
    expect(catalogChoices(normalized)).toHaveLength(1);
    expect(variantKey(old)).toBe(variantKey(current));
    expect(old.exercise).toBe("Bíceps");
  });
  it("keeps different equipment, locations, load bases and curl types distinct", () => {
    for (const other of [
      { ...old, equipment: "Halter" },
      { ...old, equipment: "Cabo" },
      { ...old, location: "Outro local" },
      { ...old, load_basis: "por_lado" },
      { ...old, exercise: "Rosca Scott" },
    ])
      expect(variantKey({ ...other, id: "other" })).not.toBe(variantKey(old));
  });
});

describe("unilateral triceps catalog", () => {
  const cable: Variant = {
    id: "historical",
    exercise: "Tríceps unilateral",
    muscle_group: "Tríceps",
    equipment: "Cabo",
    load_basis: "total",
    location: "",
    tracking: "strength",
    supports_distance: false,
  };
  const pulley = { ...cable, id: "shared", equipment: "Cabo/polia" };

  it("presents one cable/pulley choice and retains both IDs for existing workouts and drafts", () => {
    const normalized = normalizeCatalog([cable, pulley]);
    expect(normalized.map((item) => item.id)).toEqual(["historical", "shared"]);
    expect(normalized.map((item) => item.equipment)).toEqual([
      "Cabo/polia",
      "Cabo/polia",
    ]);
    expect(catalogChoices(normalized)).toHaveLength(1);
    expect(variantKey(cable)).toBe(variantKey(pulley));
    expect(cable.equipment).toBe("Cabo");
  });

  it("keeps other equipment, locations, load bases and exercises separate", () => {
    const different = [
      { ...cable, id: "machine", equipment: "Máquina" },
      { ...pulley, id: "location", location: "Outra academia" },
      { ...pulley, id: "basis", load_basis: "por_lado" },
      { ...cable, id: "other", exercise: "Tríceps corda" },
    ];
    expect(
      catalogChoices(normalizeCatalog([cable, pulley, ...different])),
    ).toHaveLength(5);
    for (const variant of different)
      expect(variantKey(variant)).not.toBe(variantKey(cable));
    expect(normalizeCatalog(different)[3].equipment).toBe("Cabo");
  });
});

describe("shoulder catalog groups", () => {
  it("lists machine and dumbbell presses beside the other shoulder exercises from live or offline data", () => {
    const machine: Variant = {
      id: "machine-press",
      exercise: "Desenvolvimento",
      muscle_group: "Ombro",
      equipment: "Máquina",
      load_basis: "total",
      location: "",
      tracking: "strength",
      supports_distance: false,
    };
    const dumbbell = {
      ...machine,
      id: "dumbbell-press",
      equipment: "Halter",
      load_basis: "por_halter",
    };
    const arnold = {
      ...dumbbell,
      id: "arnold-press",
      exercise: "Desenvolvimento Arnold",
      muscle_group: "Ombros",
    };
    const catalog = normalizeCatalog([machine, dumbbell, arnold]);
    expect([...new Set(catalog.map((item) => item.muscle_group))]).toEqual([
      "Ombros",
    ]);
    expect(catalogChoices(catalog).map((item) => item.id)).toEqual([
      machine.id,
      dumbbell.id,
      arnold.id,
    ]);
    expect(catalog[1].load_basis).toBe("por_halter");
    expect(normalizeCatalog(catalog)).toEqual(catalog);
    expect(machine.muscle_group).toBe("Ombro");
  });
});
