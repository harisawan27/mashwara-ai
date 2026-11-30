import { createPortal } from "react-dom";
import { useId } from "react";
import { useDialog } from "../hooks/useDialog";
import { useTranslation } from "../i18n";

interface TutorialModalProps {
  isOpen: boolean;
  onClose: () => void;
}

export default function TutorialModal({ isOpen, onClose }: TutorialModalProps) {
  const { t, isRTL } = useTranslation();
  const dialogRef = useDialog(isOpen, onClose);
  const titleId = useId();

  if (!isOpen) return null;

  return createPortal(
    <div className="ui-dialog-overlay fixed inset-0 z-[70] flex items-center justify-center overflow-y-auto p-3 sm:p-5" dir={isRTL ? "rtl" : "ltr"}>
      <button type="button" aria-label={t.common.close} className="absolute inset-0 h-full w-full cursor-default bg-slate-950/70 backdrop-blur-sm" onClick={onClose} />
      <section
        role="dialog"
        ref={dialogRef}
        tabIndex={-1}
        aria-modal="true"
        aria-labelledby={titleId}
        className="ui-dialog-panel relative my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl dark:border-white/10 dark:bg-[#0c1020]"
      >
        <header className="flex items-start justify-between gap-4 border-b border-slate-200 px-4 py-4 sm:px-6 dark:border-white/[0.08]">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-bold leading-snug text-slate-900 sm:text-xl dark:text-white">{t.onboarding.title}</h2>
            <p className="mt-1 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{t.onboarding.description}</p>
          </div>
          <button type="button" onClick={onClose} aria-label={t.common.close} className="ui-icon-button -mt-1 shrink-0 rounded-lg p-2 text-slate-500 hover:bg-slate-100 dark:hover:bg-white/10">
            <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path strokeLinecap="round" d="m6 6 12 12M18 6 6 18" /></svg>
          </button>
        </header>

        <div className="max-h-[min(70dvh,620px)] space-y-5 overflow-y-auto p-4 sm:p-6">
          <ol className="grid gap-2 sm:grid-cols-3" aria-label={t.emptyState.stepsTitle}>
            {t.emptyState.steps.map((step, index) => (
              <li key={step.title} className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 p-3 dark:border-white/[0.08] dark:bg-white/[0.03]">
                <span className="mb-2 flex h-7 w-7 items-center justify-center rounded-lg bg-blue-600 text-xs font-bold text-white" aria-hidden="true">{index + 1}</span>
                <h3 className="text-sm font-semibold leading-snug text-slate-900 dark:text-white">{step.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{step.description}</p>
              </li>
            ))}
          </ol>

          <section>
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t.onboarding.contextTitle}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{t.onboarding.contextDescription}</p>
          </section>

          <section className="rounded-xl border border-amber-300/70 bg-amber-50/70 p-3 dark:border-amber-400/20 dark:bg-amber-400/[0.06]">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{t.onboarding.privacyTitle}</h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">{t.onboarding.privacyDescription}</p>
          </section>
          <p className="text-xs leading-relaxed text-slate-500 dark:text-slate-400">{t.onboarding.professionalNote}</p>
        </div>

        <footer className="flex justify-end border-t border-slate-200 px-4 py-3 sm:px-6 dark:border-white/[0.08]">
          <button type="button" autoFocus onClick={onClose} className="min-h-11 w-full rounded-xl bg-blue-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:w-auto dark:focus-visible:ring-offset-[#0c1020]">
            {t.onboarding.close}
          </button>
        </footer>
      </section>
    </div>,
    document.body,
  );
}
