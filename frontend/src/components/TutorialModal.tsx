import { useCallback, useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useDialog } from "../hooks/useDialog";
import { useTranslation } from "../i18n";
import { SLIDE_VISUALS, SLIDE_VISUALS_BY_ID } from "./tutorial/TutorialVisuals";

interface TutorialModalProps {
  isOpen: boolean;
  onClose: () => void;
}

type TutorialSlide = ReturnType<typeof useTranslation>["t"]["tutorial"]["slides"][number];

function RomanUrduSlidePreview({ slide }: { slide: TutorialSlide }) {
  return (
    <div dir="ltr" className="mx-auto flex min-h-[150px] w-full max-w-md flex-col justify-center gap-3 rounded-xl border border-slate-200 bg-white p-3 shadow-sm dark:border-white/10 dark:bg-slate-900 sm:min-h-[190px] sm:p-4">
      <div className="flex min-w-0 items-center gap-3">
        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-blue-600/10 text-xl" aria-hidden="true">{slide.icon || "✦"}</span>
        <div className="min-w-0">
          <p className="text-[10px] font-semibold text-blue-700 dark:text-blue-300">{slide.title}</p>
          <h4 className="mt-0.5 text-sm font-bold leading-snug text-slate-900 dark:text-white">{slide.headline || slide.title}</h4>
        </div>
      </div>
      <div className="space-y-1.5">
        {(slide.tips || []).slice(0, 3).map((tip, index) => (
          <div key={`${index}-${tip}`} className="flex min-w-0 items-start gap-2 rounded-lg bg-slate-50 px-2.5 py-2 dark:bg-white/[0.04]">
            <span className="mt-0.5 text-blue-600 dark:text-blue-400" aria-hidden="true">{index + 1}</span>
            <span className="min-w-0 break-words text-[10px] leading-relaxed text-slate-700 dark:text-slate-300">{tip}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function TutorialModal({ isOpen, onClose }: TutorialModalProps) {
  const [currentSlide, setCurrentSlide] = useState(0);
  const { t, language, isRTL } = useTranslation();
  const titleId = useId();
  const dialogRef = useDialog(isOpen, onClose);
  const slides = t.tutorial.slides || [];
  const totalSlides = slides.length;
  const slide = slides[currentSlide] || slides[0];

  useEffect(() => {
    if (isOpen) setCurrentSlide(0);
  }, [isOpen]);

  const goBack = useCallback(() => setCurrentSlide((index) => Math.max(0, index - 1)), []);
  const goForward = useCallback(() => {
    if (currentSlide >= totalSlides - 1) onClose();
    else setCurrentSlide((index) => Math.min(totalSlides - 1, index + 1));
  }, [currentSlide, onClose, totalSlides]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKeys = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "ArrowRight") {
        if (isRTL) goBack();
        else goForward();
      }
      if (event.key === "ArrowLeft") {
        if (isRTL) goForward();
        else goBack();
      }
    };
    window.addEventListener("keydown", handleKeys);
    return () => window.removeEventListener("keydown", handleKeys);
  }, [goBack, goForward, isOpen, isRTL]);

  if (!isOpen || !slide) return null;

  const VisualComponent = (slide.id && SLIDE_VISUALS_BY_ID[slide.id]) || SLIDE_VISUALS[currentSlide] || SLIDE_VISUALS[0];
  const isLastSlide = currentSlide === totalSlides - 1;
  const stepText = t.tutorial.stepOf
    ? t.tutorial.stepOf.replace("{current}", String(currentSlide + 1)).replace("{total}", String(totalSlides))
    : `${currentSlide + 1} / ${totalSlides}`;

  return createPortal(
    <div className="ui-dialog-overlay fixed inset-0 z-[70] flex items-center justify-center overflow-hidden p-2 sm:p-4" dir={isRTL ? "rtl" : "ltr"}>
      <button type="button" aria-label={t.common.close} className="absolute inset-0 h-full w-full cursor-default bg-slate-950/70 backdrop-blur-sm" onClick={onClose} />
      <div
        ref={dialogRef}
        role="dialog"
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        className="ui-dialog-panel relative flex max-h-[96dvh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#0c1020] sm:max-h-[92dvh] sm:rounded-3xl"
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-slate-50/80 px-3 py-3 sm:px-5 sm:py-4 dark:border-white/[0.08] dark:bg-slate-900/40">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-600/10 text-lg" aria-hidden="true">{slide.icon || "✦"}</span>
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate text-sm font-bold text-slate-900 sm:text-base dark:text-white">{t.tutorial.guideTitle || "Mashwara AI Guide"}</h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400" aria-live="polite">{stepText}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button type="button" onClick={onClose} className="min-h-10 rounded-lg px-2.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10">{t.tutorial.skip || t.common.close}</button>
            <button type="button" onClick={onClose} aria-label={t.common.close} className="ui-icon-button rounded-lg p-2 text-slate-500 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10">
              <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" d="m6 6 12 12M18 6 6 18" /></svg>
            </button>
          </div>
        </header>

        <div className="shrink-0 px-3 pt-3 sm:px-5 sm:pt-4" aria-label={stepText}>
          <div className="h-1 overflow-hidden rounded-full bg-slate-200 dark:bg-white/10" role="progressbar" aria-label={t.tutorial.guideTitle} aria-valuemin={1} aria-valuemax={totalSlides} aria-valuenow={currentSlide + 1}>
            <div className="h-full rounded-full bg-blue-600 transition-[width] duration-200 motion-reduce:transition-none" style={{ width: `${((currentSlide + 1) / totalSlides) * 100}%` }} />
          </div>
          <nav aria-label={t.tutorial.guideTitle} className="mt-2 hidden gap-1 overflow-x-auto pb-1 sm:flex">
            {slides.map((item, index) => (
              <button key={item.id || index} type="button" onClick={() => setCurrentSlide(index)} aria-label={`${index + 1}: ${item.title}`} aria-current={index === currentSlide ? "step" : undefined} className={`h-1.5 min-w-2 flex-1 rounded-full transition-colors motion-reduce:transition-none ${index === currentSlide ? "bg-blue-600" : index < currentSlide ? "bg-blue-400/60" : "bg-slate-300 dark:bg-slate-700"}`} />
            ))}
          </nav>
        </div>

        <div key={slide.id || currentSlide} className="ui-scroll-region min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 sm:p-5" aria-live="polite">
          <div className="grid min-w-0 gap-4 lg:grid-cols-[1.12fr_0.88fr] lg:items-start">
            <section aria-label={t.tutorial.previewLabel} className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-slate-50/80 p-2 dark:border-white/10 dark:bg-[#11162b] sm:rounded-2xl sm:p-3">
              <p className="mb-2 text-[10px] font-semibold text-slate-500 dark:text-slate-400">{t.tutorial.previewLabel}</p>
              <div className="max-h-[32dvh] min-h-[150px] overflow-y-auto overscroll-contain sm:max-h-[38dvh] sm:min-h-[190px]">
                {language === "roman-ur" ? <RomanUrduSlidePreview slide={slide} /> : VisualComponent && <VisualComponent language={language} isRTL={isRTL} />}
              </div>
            </section>

            <article className="min-w-0 text-start">
              <div className="mb-2 flex min-w-0 flex-wrap items-start gap-2">
                {slide.tag && <span className="max-w-full rounded-full border border-blue-500/20 bg-blue-500/10 px-2 py-1 text-[10px] font-bold leading-snug text-blue-700 dark:text-blue-300">{slide.tag}</span>}
                <h3 className="min-w-0 flex-1 text-base font-bold leading-snug text-slate-900 sm:text-lg dark:text-white">{slide.headline || slide.title}</h3>
              </div>
              {(slide.body || slide.description) && <p className="text-xs leading-relaxed text-slate-600 sm:text-sm dark:text-slate-300">{slide.body || slide.description}</p>}
              {slide.tips && slide.tips.length > 0 && (
                <ul className="mt-3 grid gap-1.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
                  {slide.tips.map((tip, index) => (
                    <li key={`${index}-${tip}`} className="flex min-w-0 items-start gap-2 rounded-lg border border-slate-200/80 bg-white/70 p-2 text-[11px] leading-relaxed text-slate-700 dark:border-white/[0.06] dark:bg-white/[0.03] dark:text-slate-300">
                      <span className="mt-0.5 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true">✓</span>
                      <span className="min-w-0 break-words">{tip}</span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          </div>
        </div>

        <footer className="grid shrink-0 grid-cols-[auto_1fr_auto] items-center gap-2 border-t border-slate-200 bg-slate-50/80 px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5 dark:border-white/[0.08] dark:bg-slate-900/40">
          <button type="button" onClick={goBack} disabled={currentSlide === 0} className="min-h-11 min-w-0 rounded-xl px-3 text-xs font-semibold text-slate-700 hover:bg-slate-200/70 disabled:cursor-not-allowed disabled:opacity-40 dark:text-slate-200 dark:hover:bg-white/10">
            <span aria-hidden="true" className={isRTL ? "inline-block rotate-180" : ""}>← </span>{t.tutorial.back}
          </button>
          <span className="min-w-0 text-center text-[11px] font-medium text-slate-500 sm:text-xs dark:text-slate-400" aria-hidden="true">{currentSlide + 1} / {totalSlides}</span>
          <button type="button" onClick={goForward} className="min-h-11 min-w-0 whitespace-nowrap rounded-xl bg-blue-600 px-3 text-xs font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:px-5 sm:text-sm dark:focus-visible:ring-offset-slate-900">
            {isLastSlide ? t.tutorial.getStarted : t.tutorial.next}<span aria-hidden="true" className={isRTL ? "inline-block rotate-180" : ""}> →</span>
          </button>
        </footer>
      </div>
    </div>,
    document.body,
  );
}
