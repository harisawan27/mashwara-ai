import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import UiIcon from "./UiIcon";

interface DecisionIntelligenceDetailsProps {
  report: any;
  evidence?: any;
  webEvidence?: any;
  roles?: any[];
  t: any;
  language: string;
}

const textValue = (value: unknown): string => typeof value === "string" ? value.trim() : "";
const humanReadableText = (value: unknown): string => {
  const text = textValue(value);
  if (!text.startsWith("{")) return text;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? "" : text;
  } catch {
    return text;
  }
};

export default function DecisionIntelligenceDetails({ report, evidence, webEvidence, roles = [], t, language }: DecisionIntelligenceDetailsProps) {
  const copy = t.report;
  const consultation = report?.consultation;
  const participants = Array.isArray(consultation?.participants) ? consultation.participants : [];
  const sources = Array.isArray(webEvidence?.sources) ? webEvidence.sources : (report?.web_sources || []);
  const claims = Array.isArray(webEvidence?.claims) ? webEvidence.claims : [];
  const documentSourceCandidates = [
    evidence?.attachments,
    evidence?.sources,
    report?.evidence_sources,
    report?.evidence?.attachments,
    report?.evidence?.sources,
  ].flatMap((items) => Array.isArray(items) ? items : []);
  const documentSources: any[] = [];
  const seenDocumentSources = new Set<string>();
  for (const rawSource of documentSourceCandidates) {
    const source = typeof rawSource === "string" ? { filename: rawSource } : rawSource;
    const filename = textValue(source?.filename || source?.display_filename);
    if (!filename) continue;
    const sourceId = textValue(source?.attachment_id || source?.id);
    const sourceKey = sourceId || `${filename.toLocaleLowerCase()}|${textValue(source?.mime_type)}|${source?.size_bytes || ""}`;
    if (seenDocumentSources.has(sourceKey)) continue;
    seenDocumentSources.add(sourceKey);
    documentSources.push({ ...source, filename });
  }
  const sourcesById = new Map(sources.map((source: any) => [source.id, source]));
  const documentGroups = [
    { key: "evidence_items", title: copy.extractedDocumentEvidence, entries: Array.isArray(evidence?.evidence_items) ? evidence.evidence_items.map((item: any) => ({ text: item.excerpt, filenames: [item.source_filename], locator: item.locator })) : [] },
    { key: "facts", title: copy.documentFacts, entries: Array.isArray(evidence?.facts) ? evidence.facts.map((item: any) => ({ text: item.fact, filenames: [item.filename], locator: item.locator })) : [] },
    { key: "strengths", title: copy.documentStrengths, entries: Array.isArray(evidence?.strengths) ? evidence.strengths.map((item: any) => ({ text: item.point, filenames: item.filenames || [] })) : [] },
    { key: "gaps", title: copy.documentGaps, entries: Array.isArray(evidence?.gaps) ? evidence.gaps.map((item: any) => ({ text: item.point, filenames: item.filenames || [] })) : [] },
    { key: "constraints", title: copy.documentConstraints, entries: Array.isArray(evidence?.constraints) ? evidence.constraints.map((item: any) => ({ text: item.constraint, filenames: [item.filename] })) : [] },
    { key: "numbers", title: copy.documentNumbers, entries: Array.isArray(evidence?.numbers) ? evidence.numbers.map((item: any) => ({ text: [item.metric, item.value].filter(Boolean).join(": "), filenames: [item.filename] })) : [] },
    { key: "contradictions", title: copy.documentContradictions, entries: Array.isArray(evidence?.contradictions) ? evidence.contradictions.map((item: any) => ({ text: item.issue, filenames: item.filenames || [] })) : [] },
    { key: "unknowns", title: copy.documentUnknowns, entries: Array.isArray(evidence?.unknowns) ? evidence.unknowns.map((item: any) => ({ text: item.item, filenames: [item.filename] })) : [] },
  ].filter((group) => group.entries.length > 0);
  const researchUncertainties = Array.isArray(webEvidence?.uncertainties) ? webEvidence.uncertainties : [];
  const failedRound1 = Array.isArray(consultation?.failed_round1_roles) ? consultation.failed_round1_roles : [];
  const round2 = consultation?.round2;
  const roleName = (roleId: string) => roles.find((role) => (role.key || role.role_id) === roleId)?.name || t.agents?.[roleId]?.title || roleId;
  const isUrdu = language === "ur";
  const hasEvidence = sources.length > 0 || claims.length > 0 || documentSources.length > 0 || documentGroups.length > 0 || researchUncertainties.length > 0;

  return (
    <div className="space-y-4" dir={isUrdu ? "rtl" : "ltr"}>
      {(textValue(report?.final_mashwara) || report?.final_decision == null) && (
        <section data-pdf-section="decision-executive-verdict" aria-labelledby="decision-executive-verdict" className="rounded-2xl border border-blue-200/80 dark:border-blue-400/15 bg-blue-50/70 dark:bg-blue-500/[0.06] p-4 sm:p-5">
          <h3 id="decision-executive-verdict" className="text-xs font-bold uppercase tracking-wide text-blue-800 dark:text-blue-300">{copy.executiveVerdict}</h3>
          <div className="mt-2 text-sm leading-relaxed text-slate-800 dark:text-slate-100">
            {textValue(report?.final_mashwara)
              ? <ReactMarkdown remarkPlugins={[remarkGfm]}>{report.final_mashwara}</ReactMarkdown>
              : <p>{copy.verdictUnavailable}</p>}
          </div>
        </section>
      )}

      {participants.length > 0 && (
        <section data-pdf-section="decision-council-perspectives" aria-labelledby="decision-council-perspectives" className="rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white/70 dark:bg-white/[0.02] p-4 sm:p-5 space-y-3">
          <h3 id="decision-council-perspectives" className="text-sm font-bold text-slate-900 dark:text-white">{copy.councilPerspectives}</h3>
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
            {participants.map((person: any) => {
              const r1 = person.round1 || {};
              const r2 = person.round2 || {};
              const round1Analysis = humanReadableText(r1.analysis);
              const round2Analysis = humanReadableText(r2.analysis);
              const vote = report?.board_votes?.[person.role_id]?.vote || person.vote;
              return (
                <article key={person.role_id} className="min-w-0 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-black/10 p-3 sm:p-4 space-y-3">
                  <header className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <h4 className="font-semibold text-sm text-slate-900 dark:text-white break-words">{roleName(person.role_id)}</h4>
                      <p className="mt-0.5 text-[11px] text-slate-500">{copy.independentAnalysis}{r1.position ? ` · ${r1.position === "support" ? t.votes?.approve : r1.position === "oppose" ? t.votes?.reject : t.votes?.defer}` : ""}</p>
                    </div>
                    {vote && <span className="shrink-0 rounded-full border border-slate-300 dark:border-white/10 px-2 py-1 text-[10px] font-semibold text-slate-700 dark:text-slate-200">{["YES", "APPROVE"].includes(String(vote).toUpperCase()) ? t.votes?.approve : ["NO", "REJECT"].includes(String(vote).toUpperCase()) ? t.votes?.reject : t.votes?.defer}</span>}
                  </header>
                  {round1Analysis && <div dir="auto" className="prose prose-sm prose-slate dark:prose-invert max-w-none text-xs leading-relaxed break-words"><ReactMarkdown remarkPlugins={[remarkGfm]}>{round1Analysis}</ReactMarkdown></div>}
                  {!round1Analysis && Array.isArray(r1.rationale) && r1.rationale.length > 0 && <ul className="list-disc ps-5 text-xs leading-relaxed text-slate-700 dark:text-slate-300">{r1.rationale.filter((item: any) => typeof item === "string").map((item: string, i: number) => <li key={i} dir="auto">{item}</li>)}</ul>}
                  {textValue(r1.key_concern) && <p dir="auto" className="rounded-lg border-s-2 border-amber-400 bg-amber-50/70 dark:bg-amber-400/[0.06] px-3 py-2 text-xs leading-relaxed text-slate-700 dark:text-slate-300"><strong>{t.canvas.keyRisks}:</strong> {textValue(r1.key_concern)}</p>}
                  {r2.status === "completed" && (textValue(r2.rebuttal) || textValue(r2.challenge_to) || textValue(r2.analysis)) && (
                    <div className="border-t border-slate-200 dark:border-white/[0.08] pt-3 space-y-1.5">
                      <p className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">{copy.targetedChallenge}</p>
                      {textValue(r2.challenge_to) && <p dir="auto" className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{r2.challenge_to}</p>}
                      {textValue(r2.rebuttal) && <p dir="auto" className="text-xs leading-relaxed text-slate-700 dark:text-slate-200">{r2.rebuttal}</p>}
                      {r2.final_position && <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300"><strong>{copy.finalPosition}:</strong> {r2.final_position === "support" ? t.votes?.approve : r2.final_position === "oppose" ? t.votes?.reject : t.votes?.defer}</p>}
                      {textValue(r2.changed_mind_on) && <p dir="auto" className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">{r2.changed_mind_on}</p>}
                      {!textValue(r2.rebuttal) && !textValue(r2.challenge_to) && round2Analysis && <div dir="auto" className="prose prose-sm prose-slate dark:prose-invert max-w-none text-xs leading-relaxed break-words"><ReactMarkdown remarkPlugins={[remarkGfm]}>{round2Analysis}</ReactMarkdown></div>}
                    </div>
                  )}
                  {r2.status === "failed" && <p className="text-xs text-amber-700 dark:text-amber-300">{copy.responseFailed}</p>}
                </article>
              );
            })}
          </div>
        </section>
      )}

      {hasEvidence && (
        <section data-pdf-section="decision-evidence" aria-labelledby="decision-evidence-title" className="rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-white/70 dark:bg-white/[0.02] p-4 sm:p-5 space-y-4">
          <h3 id="decision-evidence-title" className="text-sm font-bold text-slate-900 dark:text-white">{copy.evidenceAndSources}</h3>
          {documentSources.length > 0 && <div className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200">{copy.attachedDocuments}</h4>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {documentSources.map((document: any, index: number) => {
                const extension = document.filename.includes(".") ? document.filename.split(".").pop()?.toUpperCase() : "";
                const sizeBytes = Number(document.size_bytes) || 0;
                const sizeLabel = sizeBytes > 0
                  ? sizeBytes < 1024 * 1024
                    ? `${Math.max(1, Math.round(sizeBytes / 1024))} KB`
                    : `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
                  : "";
                return <li key={document.attachment_id || `${document.filename}-${index}`} className="flex min-w-0 items-center gap-3 rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-black/10 px-3 py-3">
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-blue-600/10 text-blue-700 dark:text-blue-300" aria-hidden="true">
                    <UiIcon name="document" className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span dir="auto" className="block break-all text-xs font-semibold text-slate-800 dark:text-slate-100">{document.filename}</span>
                    {(extension || sizeLabel) && <span className="mt-0.5 block text-[10px] text-slate-500 dark:text-slate-400">{[extension, sizeLabel].filter(Boolean).join(" · ")}</span>}
                  </span>
                </li>;
              })}
            </ul>
          </div>}
          {claims.length > 0 && <div className="space-y-2">
            {claims.map((claim: any, index: number) => {
              const grounded = claim.confidence === "grounded";
              const linkedSources = (claim.source_ids || []).map((id: string) => sourcesById.get(id)).filter(Boolean) as any[];
              return <article key={claim.id || index} className="rounded-xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-black/10 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${grounded ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/10 dark:text-emerald-300" : "bg-amber-100 text-amber-800 dark:bg-amber-500/10 dark:text-amber-300"}`}>{grounded ? copy.grounded : copy.unverified}</span>
                  <span className="text-[10px] text-slate-400">{t.webSearch?.sourcesTitle}</span>
                </div>
                <p dir="auto" className="mt-2 text-xs leading-relaxed text-slate-800 dark:text-slate-200">{claim.claim}</p>
                {linkedSources.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">{linkedSources.map((source: any) => <li key={source.id} className="max-w-full"><a href={source.url} target="_blank" rel="noopener noreferrer" className="inline-flex max-w-full flex-col items-start rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-white/[0.04] px-2 py-1 text-[10px] text-blue-700 dark:text-blue-300 hover:underline"><span className="flex max-w-full items-center gap-1"><span className="truncate">{source.title || source.domain}</span><span aria-hidden="true">↗</span></span><span dir="ltr" className="max-w-full break-all text-[9px] text-slate-500">{source.url}</span></a></li>)}</ul>}
              </article>;
            })}
          </div>}
          {documentGroups.map((group) => <div key={group.key} className="space-y-2">
            <h4 className="text-xs font-semibold text-slate-700 dark:text-slate-200"><UiIcon name="document" className="me-1 inline-block h-3.5 w-3.5" />{group.title}</h4>
            {group.entries.map((item: any, index: number) => <article key={`${group.key}-${index}`} className="rounded-lg border border-slate-200 dark:border-white/[0.08] px-3 py-2">
              <p dir="auto" className="text-xs leading-relaxed text-slate-700 dark:text-slate-300">{item.text}</p>
              {(item.filenames?.length > 0 || item.locator) && <p dir="auto" className="mt-1 text-[10px] text-slate-500">{item.filenames?.filter(Boolean).join(", ")}{item.filenames?.filter(Boolean).length && item.locator ? " · " : ""}{item.locator}</p>}
            </article>)}
          </div>)}
          {researchUncertainties.length > 0 && <div className="rounded-xl border border-amber-200 dark:border-amber-400/15 bg-amber-50/60 dark:bg-amber-400/[0.04] p-3">
            <h4 className="text-xs font-semibold text-amber-800 dark:text-amber-300">{copy.researchUncertainties}</h4>
            <ul className="mt-2 list-disc ps-5 space-y-1 text-xs leading-relaxed text-slate-700 dark:text-slate-300">{researchUncertainties.map((uncertainty: string, index: number) => <li key={index} dir="auto">{uncertainty}</li>)}</ul>
          </div>}
          <p className="border-t border-slate-200 dark:border-white/[0.08] pt-3 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{copy.noClaimAttribution}</p>
        </section>
      )}

      {consultation && (
        <section data-pdf-section="decision-transparency" aria-labelledby="decision-transparency-title" className="rounded-2xl border border-slate-200 dark:border-white/[0.08] bg-slate-50/70 dark:bg-white/[0.02] p-4 sm:p-5">
          <h3 id="decision-transparency-title" className="text-sm font-bold text-slate-900 dark:text-white">{copy.consultationTransparency}</h3>
          <p className="mt-2 text-xs leading-relaxed text-slate-600 dark:text-slate-300">{participants.length} {copy.specialistsParticipated}: {participants.map((person: any) => roleName(person.role_id)).join(", ")}</p>
          <div className="mt-3 flex flex-wrap gap-2 text-[11px]">
            {consultation.status === "partial" ? <span className="rounded-full bg-amber-100 dark:bg-amber-500/10 px-2.5 py-1 text-amber-800 dark:text-amber-300">{copy.partialResult}</span> : <span className="rounded-full bg-emerald-100 dark:bg-emerald-500/10 px-2.5 py-1 text-emerald-800 dark:text-emerald-300">{t.common.complete}</span>}
            {round2?.status === "skipped" && <span className="rounded-full bg-slate-200 dark:bg-white/10 px-2.5 py-1 text-slate-700 dark:text-slate-300">{copy.roundTwoSkipped}</span>}
            {failedRound1.map((roleId: string) => <span key={roleId} className="rounded-full bg-red-100 dark:bg-red-500/10 px-2.5 py-1 text-red-800 dark:text-red-300">{roleName(roleId)} · {copy.responseFailed}</span>)}
            {(round2?.failed_roles || []).map((roleId: string) => <span key={`r2-${roleId}`} className="rounded-full bg-red-100 dark:bg-red-500/10 px-2.5 py-1 text-red-800 dark:text-red-300">{roleName(roleId)} · {copy.responseFailed}</span>)}
            {participants.filter((person: any) => person.round2?.status === "not_selected").map((person: any) => <span key={`not-selected-${person.role_id}`} className="rounded-full bg-slate-200 dark:bg-white/10 px-2.5 py-1 text-slate-700 dark:text-slate-300">{roleName(person.role_id)} · {copy.noChallengeSelected}</span>)}
          </div>
        </section>
      )}
    </div>
  );
}
