// A collision is the only reason to ask about replacement. The native
// command rechecks both files after the user responds.
export async function resolveFileConflict(
  name: string,
  run: (replace: string | null) => Promise<string>,
): Promise<string> {
  try {
    return await run(null);
  } catch (error) {
    const match = /^FOLION_CONFLICT:([0-9.:-]+)$/.exec(String(error));
    if (!match) throw error;
    const { confirm } = await import('@tauri-apps/plugin-dialog');
    const replace = await confirm(`目标位置已有「${name}」。替换后，原有文件的内容将被覆盖。`, {
      title: '替换同名文件？', kind: 'warning', okLabel: '替换', cancelLabel: '取消',
    });
    if (!replace) throw new Error('已取消替换，两个文件均已保留');
    return run(match[1]);
  }
}
