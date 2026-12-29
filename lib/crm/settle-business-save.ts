export type BusinessSaveRefresh = { message: string; refreshed: boolean };

/** Keep the confirmed save outcome when its follow-up list refresh fails. */
export async function settleBusinessSave(
  message: string,
  refresh: () => Promise<boolean>,
): Promise<BusinessSaveRefresh> {
  try {
    return { message, refreshed: await refresh() };
  } catch {
    return { message, refreshed: false };
  }
}
