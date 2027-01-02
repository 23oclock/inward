export async function copyBlockReference(
  blockId: string,
  clipboard: Pick<Clipboard, 'writeText'> | undefined,
  notify: (message: string) => void,
): Promise<void> {
  if (!clipboard) return;
  try {
    await clipboard.writeText(`[[${blockId}]]`);
    notify('已复制块引用');
  } catch {
    notify('复制失败');
  }
}
