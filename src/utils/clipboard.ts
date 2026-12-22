export async function copyTextReliable(text: string): Promise<boolean> {
  const clipboardPromise =
    typeof navigator !== 'undefined' && navigator.clipboard?.writeText
      ? navigator.clipboard
          .writeText(text)
          .then(() => true)
          .catch(() => false)
      : null;

  let execOk = false;
  if (typeof document !== 'undefined') {
    try {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.top = '0';
      textarea.style.left = '-9999px';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.focus();
      textarea.select();
      textarea.setSelectionRange(0, text.length);
      execOk = document.execCommand('copy');
      document.body.removeChild(textarea);
    } catch {
      execOk = false;
    }
  }

  if (clipboardPromise) {
    const apiOk = await clipboardPromise;
    return apiOk || execOk;
  }
  return execOk;
}
