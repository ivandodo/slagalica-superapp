import { forwardRef, useEffect, useId, useImperativeHandle, useRef } from 'react';

interface NavigatorWithUAData extends Navigator {
  userAgentData?: {
    platform?: string;
  };
}

function getPlatformSwitchHint(): string {
  if (typeof navigator === 'undefined') {
    return 'Промена: Super + Space, или додајте српски (ћирилица) распоред у подешавањима система.';
  }
  const nav = navigator as NavigatorWithUAData;
  const ua = nav.userAgent ?? '';
  if (/iPhone|iPad|Android/i.test(ua)) {
    return 'Додирните 🌐 на тастатури и изаберите Српски (ћирилица).';
  }
  const platform = nav.userAgentData?.platform ?? nav.platform ?? ua;
  if (/mac/i.test(platform)) {
    return 'Промена: Control + Space или тастер 🌐. Додавање: System Settings → Keyboard → Input Sources → Serbian (Cyrillic).';
  }
  if (/win/i.test(platform)) {
    return 'Промена: Win + Space. Додавање: Settings → Time & language → Language & region → Српски (ћирилица).';
  }
  return 'Промена: Super + Space, или додајте српски (ћирилица) распоред у подешавањима система.';
}

export const KeyboardLayoutDialog = forwardRef<HTMLDialogElement>(
  function KeyboardLayoutDialog(_props, ref) {
    const innerRef = useRef<HTMLDialogElement>(null);
    const titleId = useId();

    useImperativeHandle(ref, () => innerRef.current as HTMLDialogElement);

    useEffect(() => {
      const dialog = innerRef.current;
      if (!dialog) return;

      // Fallback light-dismiss for browsers without native HTMLDialogElement.closedBy support
      if (!('closedBy' in HTMLDialogElement.prototype)) {
        const handleClick = (event: MouseEvent) => {
          if (event.target !== dialog) return;
          const rect = dialog.getBoundingClientRect();
          const isDialogContent =
            rect.top <= event.clientY &&
            event.clientY <= rect.top + rect.height &&
            rect.left <= event.clientX &&
            event.clientX <= rect.left + rect.width;
          if (!isDialogContent) {
            dialog.close();
          }
        };
        dialog.addEventListener('click', handleClick);
        return () => dialog.removeEventListener('click', handleClick);
      }
    }, []);

    const platformHint = getPlatformSwitchHint();

    return (
      <dialog
        ref={innerRef}
        id="keyboard-layout-dialog"
        aria-labelledby={titleId}
        className="rules-dialog"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="rules-dialog__inner">
          <header className="rules-dialog__header">
            <h1 id={titleId} className="rules-dialog__title">
              Укључите ћириличну тастатуру
            </h1>
          </header>

          <div className="rules-dialog__body">
            <div className="rule-block">
              <p>
                Куцање ради само са српском ћириличном тастатуром. Слова можете бирати и кликом
                на плочице.
              </p>
            </div>
            <div className="rule-block">
              <p>{platformHint}</p>
            </div>
          </div>

          <footer className="rules-dialog__footer">
            <form method="dialog">
              <button type="submit" className="btn btn-gold" autoFocus>
                Разумем
              </button>
            </form>
          </footer>
        </div>
      </dialog>
    );
  }
);
