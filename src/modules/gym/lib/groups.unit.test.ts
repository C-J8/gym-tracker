import { describe, expect, it } from "vitest";
import { invitationCode, invitationLink } from "./groups";

describe("group invitations", () => {
  const code = "aB_12-xy".repeat(4);
  it("accepts a copied code or invitation link without changing case", () => {
    expect(invitationCode(`  ${code}  `)).toBe(code);
    const link = invitationLink("https://gym.example", code);
    expect(new URL(link).pathname).toBe("/academia");
    expect(invitationCode(link)).toBe(code);
    expect(new URL(link).searchParams.has("t")).toBe(false);
  });
  it("rejects unrelated links, missing and malformed codes", () => {
    for (const value of [
      "",
      "x",
      code + "x",
      "https://gym.example/academia",
      "https://gym.example/?convite=invalid",
      "<script>bad</script>",
    ])
      expect(invitationCode(value)).toBe("");
  });
});
