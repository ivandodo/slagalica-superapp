import { useEffect, useId, useRef } from 'react';
import { BookOpen, X } from 'lucide-react';

interface RulesDialogProps {
  totalWords?: number;
}

export function RulesDialog({ totalWords }: RulesDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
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

  const openRules = () => {
    dialogRef.current?.showModal();
  };

  return (
    <>
      <button type="button" className="btn btn-ghost" onClick={openRules}>
        <BookOpen size={17} aria-hidden="true" />
        <span>Правила</span>
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="rules-dialog"
        {...({ closedby: 'any' } as Record<string, string>)}
      >
        <div className="rules-dialog__inner">
          <header className="rules-dialog__header">
            <h1 id={titleId} className="rules-dialog__title">
              Правила игре „Слагалица“
            </h1>
            <form method="dialog">
              <button
                type="submit"
                className="icon-close-btn"
                aria-label="Затвори правила"
                autoFocus
              >
                <X size={20} aria-hidden="true" />
              </button>
            </form>
          </header>

          <div className="rules-dialog__body">
            <section className="rule-block">
              <h2>1. Избор 12 слова (Азбука)</h2>
              <p>
                Игра се на <strong>српској ћирилици</strong> (30 слова азбуке, где су{' '}
                <strong>Љ, Њ и Џ</strong> појединачна слова). Притиском на дугме{' '}
                <kbd>СТОП</kbd> (тастер <kbd>Space</kbd> или изговорите „стоп“) заустављате једно по једно од 12
                слова. Свака комбинација гарантовано садржи реч од{' '}
                <strong>најмање 10 слова</strong>.
              </p>
            </section>

            <section className="rule-block">
              <h2>2. Дозвољени облици речи</h2>
              <p>
                Речник прати{' '}
                <strong>
                  стандардни екавски изговор и Правопис српскога језика (РТС ТВ Слагалица
                  стандард)
                </strong>
                .
              </p>
              <ul>
                <li>
                  <strong>Именице:</strong> номинатив једнине <em>и номинатив множине</em> (нпр.{' '}
                  <code>РАЧУНАР</code> и <code>РАЧУНАРИ</code>, <code>КЊИГА</code> и{' '}
                  <code>КЊИГЕ</code>).
                </li>
                <li>
                  <strong>Придеви:</strong> основни облик (позитив) у номинативу једнине{' '}
                  <em>и номинативу множине</em> (нпр. <code>ЗЕЛЕН</code>, <code>ЗЕЛЕНИ</code>,{' '}
                  <code>ЗЕЛЕНЕ</code>, <code>ЗЕЛЕНА</code>).
                </li>
                <li>
                  <strong>Глаголи:</strong> искључиво инфинитив (нпр. <code>ПРОГРАМИРАТИ</code>,{' '}
                  <code>ПИСАТИ</code>, <code>ПЕЋИ</code>), као и глаголске именице у номинативу.
                </li>
                <li>
                  <strong>Остале врсте речи:</strong> прилози у позитиву, заменице и бројеви у
                  номинативу, предлози, везници, речце и узвици.
                </li>
                <li>
                  <strong>Нису дозвољени:</strong> властита имена и топоними, скраћенице, коси
                  падежи (генитив, датив, инструментал...), лични глаголски облици нити
                  компаративи/суперлативи.
                </li>
              </ul>
            </section>

            <section className="rule-block">
              <h2>3. Време и бодовање</h2>
              <ul>
                <li>
                  За проналажење најдуже речи имате <strong>60 секунди</strong>. Свако извучено
                  слово може се искористити највише једном.
                </li>
                <li>
                  Свако слово признате речи доноси <strong>2 поена</strong>.
                </li>
                <li>
                  <strong>Бонус за дужу реч (+3 поена):</strong> у игри за 2 играча добија га
                  такмичар са дужом признатом речју (ако су речи исте дужине, предност има
                  такмичар који је бирао слова у тој рунди). У игри за 1 играча добија се за реч
                  од 10+ слова.
                </li>
                <li>
                  <strong>Бонус за максималну дужину (+5 поена):</strong> за реч која достигне
                  максималну могућу дужину речи компјутера!
                </li>
              </ul>
            </section>

            <section className="rule-block">
              <h2>4. Тастатура и пречице</h2>
              <p>
                Куцање ради само са српском ћириличном тастатуром; слова можете бирати и кликом на
                плочице. <kbd>Space</kbd>/<kbd>Enter</kbd> зауставља слова, <kbd>Backspace</kbd>{' '}
                брише, а <kbd>Enter</kbd> потврђује реч.
              </p>
              {totalWords ? (
                <p className="rules-dialog__meta">
                  Уграђени речник садржи <strong>{totalWords.toLocaleString('sr-RS')}</strong>{' '}
                  проверених ћириличних речи (2–12 слова).
                </p>
              ) : null}
            </section>
          </div>

          <footer className="rules-dialog__footer">
            <form method="dialog">
              <button type="submit" className="btn btn-gold">
                Разумем, назад у игру
              </button>
            </form>
          </footer>
        </div>
      </dialog>
    </>
  );
}
