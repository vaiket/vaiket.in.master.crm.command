export type BusinessPhoneConflict = {
  kind: "existing_business" | "archived_business" | "other_staff_lead" | "duplicate_lead";
  phone: string | null;
};

export function parseBusinessPhoneConflict(
  message: string,
  submittedPhones: readonly string[],
): BusinessPhoneConflict | null {
  const lower = message.toLowerCase();
  const phone = submittedPhones.find((candidate) => candidate && message.includes(candidate)) ?? null;

  if (lower.includes("archived business")) return { kind: "archived_business", phone };
  if (lower.includes("another active business") || lower.includes("already assigned to an active business")) {
    return { kind: "existing_business", phone };
  }
  if (lower.includes("owned by another staff member")) return { kind: "other_staff_lead", phone };
  if (lower.includes("multiple standalone crm leads") || lower.includes("multiple existing crm leads")) {
    return { kind: "duplicate_lead", phone };
  }
  return null;
}
