export async function copyTextFrom(element) {
  const field = element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement;
  const text = field ? element.value : element.textContent;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch { /* Используем выделение, если Clipboard API недоступен. */ }
  }
  const selection = document.getSelection();
  if (field) {
    element.focus({ preventScroll: true });
    element.select();
  } else {
    const range = document.createRange();
    range.selectNodeContents(element);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  try {
    const copied = document.execCommand('copy');
    if (copied && !field) selection.removeAllRanges();
    return copied;
  } catch {
    return false;
  }
}
