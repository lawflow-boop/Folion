// A resolved write is the only acknowledgement. Do not replace the
// clipboard with empty output or report success after a rejected write.
export async function copyText(text: string, notify?: (message: string) => void, success?: string) {
  if (!text.trim()) {
    notify?.('没有可复制的内容');
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    notify?.('复制失败，请检查剪贴板权限或手动复制');
    return false;
  }
  if (success) notify?.(success);
  return true;
}
