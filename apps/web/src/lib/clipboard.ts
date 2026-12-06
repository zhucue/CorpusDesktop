/** Copy to the clipboard; false where it is unavailable (plain-http hosts, denied permission). */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export const COPIED = "已复制";
export const COPY_FAILED = "复制失败，请手动选中复制";
