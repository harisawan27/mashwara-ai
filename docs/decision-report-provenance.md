# Decision report evidence provenance

## Data available today

- Web research packs contain claims with `source_ids`, and source records contain stable IDs, titles, URLs, domains, types, and access times. This supports showing a web claim beside the exact sources already attached to it.
- Document evidence packs contain excerpts and facts with a filename and, when the extractor can identify one, a locator. Other extracted categories associate their entry with one or more filenames. They do not currently have stable evidence IDs.
- Specialist outputs contain positions, rationale, concerns, assumptions, and actual Round 2 rebuttal fields. They do not refer to web claim IDs or document evidence IDs.
- Lead Advisor output contains a recommendation, risks, actions, assumptions, and disagreement summaries. It does not return evidence references for those report sections.

The report therefore renders existing web claim-to-source and document item-to-file relationships. It does not imply that a source supports a particular recommendation or that a specialist relied on a particular source. No such relationship is currently returned by the agents.

## Backward-compatible provenance proposal

When agent prompts and output validation can return explicit references, add an optional `report.provenance` object. Older reports may omit it. Only accept references that resolve to an evidence record in the same consultation.

```json
{
  "provenance": {
    "version": 1,
    "evidence": [
      { "id": "claim_1", "kind": "web_claim", "source_ids": ["web_1"] },
      { "id": "doc_1", "kind": "document_fact", "filename": "plan.pdf", "locator": "Section 2" }
    ],
    "report_links": [
      { "section_id": "recommended_actions", "supporting_evidence_ids": ["claim_1"], "contradicting_evidence_ids": ["doc_1"] }
    ],
    "specialist_links": [
      { "role_id": "financial_advisor", "round": 1, "evidence_ids": ["doc_1"], "relationship": "supports" }
    ]
  }
}
```

The application should leave unsupported links absent, reject unknown evidence IDs, and preserve all current report fields. A provenance schema alone is not evidence: the agent response must explicitly identify each relationship before it is stored or displayed.

## Data flow implemented

- Live consultation evidence events are retained in frontend meeting state.
- Authenticated saved consultations reuse evidence packs already stored with stream data.
- Guest snapshots include the same evidence packs and retain the existing snapshot size limit.
- Read-only reports and PDF export render the same report-detail component.
- New consultation metadata records completed Round 1 perspectives, actual Round 2 responses, failed responses, and skipped rounds. Missing verdict, confidence, risk, and action fields remain absent rather than receiving invented values.
