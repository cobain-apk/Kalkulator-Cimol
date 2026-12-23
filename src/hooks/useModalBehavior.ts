import {useEffect, useRef, useState} from 'react';

let openModalLockCount = 0;
let previousBodyOverflow = '';

interface ModalViewportState {
  keyboardInset: number;
  maxSheetHeight: number | undefined;
}

/**
 * Provides Escape-key dismissal, reference-counted background scroll lock,
 * and mobile virtual-keyboard viewport awareness so modal OK/Selesai footers
 * never get buried behind the phone keyboard.
 */
export function useModalBehavior(
  isOpen: boolean,
  onClose: () => void,
  canClose = true,
): ModalViewportState {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const canCloseRef = useRef(canClose);
  canCloseRef.current = canClose;

  const [viewportState, setViewportState] = useState<ModalViewportState>({
    keyboardInset: 0,
    maxSheetHeight: undefined,
  });

  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') return;

    if (openModalLockCount === 0) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    openModalLockCount += 1;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && canCloseRef.current) {
        event.stopPropagation();
        onCloseRef.current();
      }
    };

    const updateVisualViewport = () => {
      if (typeof window === 'undefined') return;
      const vv = window.visualViewport;
      if (!vv) {
        setViewportState({keyboardInset: 0, maxSheetHeight: undefined});
        return;
      }
      const rawInset = Math.max(0, Math.round(window.innerHeight - (vv.height + vv.offsetTop)));
      const keyboardInset = rawInset > 80 ? rawInset : 0;
      const maxSheetHeight =
        keyboardInset > 0
          ? Math.max(220, Math.floor(vv.height - 16))
          : Math.max(260, Math.floor(vv.height * 0.9));
      setViewportState({keyboardInset, maxSheetHeight});
    };

    updateVisualViewport();
    document.addEventListener('keydown', handleKeyDown);
    const vv = typeof window !== 'undefined' ? window.visualViewport : null;
    vv?.addEventListener('resize', updateVisualViewport);
    vv?.addEventListener('scroll', updateVisualViewport);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      vv?.removeEventListener('resize', updateVisualViewport);
      vv?.removeEventListener('scroll', updateVisualViewport);
      setViewportState({keyboardInset: 0, maxSheetHeight: undefined});
      openModalLockCount = Math.max(0, openModalLockCount - 1);
      if (openModalLockCount === 0) {
        document.body.style.overflow = previousBodyOverflow;
      }
    };
  }, [isOpen]);

  return viewportState;
}
