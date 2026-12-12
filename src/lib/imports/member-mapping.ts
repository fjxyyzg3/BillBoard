export type ImportedMemberResolution = {
  externalName: string | null;
  fallbackApplied: boolean;
  memberId: string;
};

export function normalizeImportedMemberName(value: string | null | undefined): string | null {
  const normalized = String(value ?? "").trim();

  return normalized ? normalized : null;
}

export function resolveImportedMember(
  rawName: string | null | undefined,
  mappingByExternalName: ReadonlyMap<string, string>,
  currentMemberId: string,
): ImportedMemberResolution {
  const externalName = normalizeImportedMemberName(rawName);

  if (!externalName) {
    return { externalName: null, fallbackApplied: false, memberId: currentMemberId };
  }

  const mappedMemberId = mappingByExternalName.get(externalName);

  if (!mappedMemberId) {
    return { externalName, fallbackApplied: true, memberId: currentMemberId };
  }

  return { externalName, fallbackApplied: false, memberId: mappedMemberId };
}
