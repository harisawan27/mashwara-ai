"""
Mashwara AI — Consultation Deliberation Pipeline Runner
======================================================
Native trilingual multi-agent orchestration for Urdu, Roman Urdu, and English:
- Full concurrency for Round 1 (all 6 specialists launch at T+0)
- Independent real-time streaming via SSE as tokens arrive
- Authoritative in-memory result collection
- Selective Round 2 (2-3 specialists with material disagreements; skipped if consensus)
- Lead Advisor final synthesis with immutable specialist votes
- Lightweight timing observability
"""

import json
import re
import time
import asyncio
import logging
from typing import Any, Dict, List, Optional, Tuple, AsyncGenerator

from google import genai
import google.genai.types as genai_types

from agents.board_config import (
    CONSULTATION_MODEL,
    SPECIALIST_MODEL,
    DELIBERATION_MODEL,
    LEAD_ADVISOR_MODEL,
    CHAT_MODEL,
    SEARCH_MODEL,
    FAST_SPECIALIST_MODEL,
    SPECIALIST_FALLBACK_MODEL,
    SPECIALIST_TOKENS,
    REBUTTAL_TOKENS,
    LEAD_ADVISOR_TOKENS,
    ROLE_METADATA,
    LEGACY_ROLE_MAP,
    get_council_roles,
    get_specialist_prompt,
    get_rebuttal_prompt,
    get_lead_advisor_prompt,
)
from agents.language_intelligence import (
    ConsultationContext,
    resolve_consultation_language,
    detect_consultation_domain,
)
from agents.decision_router import route_consultation_council
from agents.evidence_extractor import FileEvidencePack, format_evidence_for_prompt
from agents.web_research import WebEvidencePack, format_web_evidence_for_prompt
from templates.board_templates import TemplateType

logger = logging.getLogger("mashwara_ai.agents")


# ---------------------------------------------------------------------------
# Thinking tag parser (preserved for backward compatibility with external callers)
# ---------------------------------------------------------------------------
class AgentStreamParser:
    def __init__(self):
        self.is_thinking = False
        self.buffer = ""

    def process_chunk(self, chunk: str):
        self.buffer += chunk
        start_markers = ["<think>", "<THINKING>", "**Reasoning:**", "Reasoning:", "**Thinking Process:**"]
        end_markers = ["</think>", "</THINKING>", "**Final Analysis:**", "Final Analysis:", "**Analysis:**"]

        while self.buffer:
            if not self.is_thinking:
                best_idx = -1
                best_len = 0
                for m in start_markers:
                    idx = self.buffer.find(m)
                    if idx != -1 and (best_idx == -1 or idx < best_idx):
                        best_idx = idx
                        best_len = len(m)

                if best_idx != -1:
                    before = self.buffer[:best_idx]
                    if before:
                        yield (False, before)
                    self.is_thinking = True
                    self.buffer = self.buffer[best_idx + best_len:]
                else:
                    yield (False, self.buffer)
                    self.buffer = ""
            else:
                best_idx = -1
                best_len = 0
                for m in end_markers:
                    idx = self.buffer.find(m)
                    if idx != -1 and (best_idx == -1 or idx < best_idx):
                        best_idx = idx
                        best_len = len(m)

                if best_idx != -1:
                    before = self.buffer[:best_idx]
                    if before:
                        yield (True, before)
                    self.is_thinking = False
                    self.buffer = self.buffer[best_idx + best_len:]
                else:
                    yield (True, self.buffer)
                    self.buffer = ""


# ---------------------------------------------------------------------------
# Output Extraction Helpers
# ---------------------------------------------------------------------------
def _normalize_position(raw_pos: Any) -> str:
    s = str(raw_pos or "").lower().strip()
    if any(w in s for w in ["support", "yes", "approve", "ha", "haan", "favor", "agree"]):
        return "support"
    if any(w in s for w in ["oppose", "no", "reject", "nahi", "nahin", "against", "disagree"]):
        return "oppose"
    return "uncertain"


def _extract_json_block(text: str) -> Optional[Dict[str, Any]]:
    """Extracts a JSON object from markdown code blocks or text."""
    if not text:
        return None
    # 1. Try markdown fenced block
    matches = re.findall(r'```(?:json)?\s*(\{[\s\S]*?\})\s*```', text, re.IGNORECASE)
    for m in reversed(matches):
        try:
            return json.loads(m)
        except Exception:
            continue

    # 2. Try outermost braces
    brace_match = re.search(r'\{[\s\S]*\}', text)
    if brace_match:
        try:
            return json.loads(brace_match.group())
        except Exception:
            pass

    return None


def parse_specialist_output(raw_text: str) -> Dict[str, Any]:
    """Parses Round 1 structured output from a specialist agent."""
    data = _extract_json_block(raw_text) or {}
    
    position = _normalize_position(data.get("position"))
    confidence_reported = isinstance(data.get("confidence"), (int, float)) and not isinstance(data.get("confidence"), bool)
    try:
        conf = int(data.get("confidence", 65))
        conf = max(0, min(100, conf))
    except (ValueError, TypeError):
        conf = 65

    rationale = data.get("rationale") or []
    if isinstance(rationale, str):
        rationale = [rationale]

    # Clean text to show in the UI card (strip raw JSON block if desired, or keep prose)
    clean_text = re.sub(r'```(?:json)?\s*\{[\s\S]*?\}\s*```', '', raw_text).strip()
    if not clean_text:
        clean_text = raw_text.strip()

    return {
        "position": position,
        "confidence": conf,
        "confidence_reported": confidence_reported,
        "rationale": rationale,
        "key_concern": data.get("key_concern", ""),
        "assumptions": data.get("assumptions", []),
        "question_that_matters": data.get("question_that_matters", ""),
        "clean_text": clean_text,
        "full_text": raw_text,
    }


def parse_rebuttal_output(raw_text: str, fallback_position: str, fallback_conf: int) -> Dict[str, Any]:
    """Parses Round 2 rebuttal output."""
    data = _extract_json_block(raw_text) or {}
    
    final_pos = data.get("final_position") or data.get("position")
    final_pos = _normalize_position(final_pos) if final_pos else fallback_position

    reported_confidence = data.get("final_confidence")
    if reported_confidence is None:
        reported_confidence = data.get("confidence")
    confidence_reported = isinstance(reported_confidence, (int, float)) and not isinstance(reported_confidence, bool)
    try:
        final_conf = int(reported_confidence if reported_confidence is not None else fallback_conf)
        final_conf = max(0, min(100, final_conf))
    except (ValueError, TypeError):
        final_conf = fallback_conf

    clean_text = re.sub(r'```(?:json)?\s*\{[\s\S]*?\}\s*```', '', raw_text).strip()
    if not clean_text:
        clean_text = raw_text.strip()

    return {
        "challenge_to": data.get("challenge_to", ""),
        "rebuttal": data.get("rebuttal", ""),
        "changed_mind_on": data.get("changed_mind_on", ""),
        "final_position": final_pos,
        "final_confidence": final_conf,
        "confidence_reported": confidence_reported,
        "clean_text": clean_text,
        "full_text": raw_text,
    }


def select_rebuttal_specialists(round1_results: Dict[str, Dict[str, Any]]) -> List[str]:
    """
    Selects 2-3 specialists involved in the strongest relevant disagreement(s).
    If there is effectively unanimous agreement, returns [] to skip Round 2.
    """
    positions = {rk: res.get("position", "uncertain") for rk, res in round1_results.items()}
    
    supports = [rk for rk, pos in positions.items() if pos == "support"]
    opposes = [rk for rk, pos in positions.items() if pos == "oppose"]
    uncertains = [rk for rk, pos in positions.items() if pos == "uncertain"]

    # If consensus (all agree, or almost all agree with 0 opposition)
    if len(supports) >= 5 and not opposes:
        return []
    if len(opposes) >= 5 and not supports:
        return []

    selected: List[str] = []
    # Primary debate: supporters vs opposers
    if supports and opposes:
        top_supporter = max(supports, key=lambda k: round1_results[k].get("confidence", 50))
        top_opposer = max(opposes, key=lambda k: round1_results[k].get("confidence", 50))
        selected.extend([top_supporter, top_opposer])
        
        # 3rd participant: critical_challenger, financial_advisor, or an uncertain voice
        if "critical_challenger" in round1_results and "critical_challenger" not in selected:
            selected.append("critical_challenger")
        elif "financial_advisor" in round1_results and "financial_advisor" not in selected:
            selected.append("financial_advisor")
        elif uncertains:
            selected.append(uncertains[0])
    elif opposes and not supports:
        selected.extend(opposes[:2])
        if "critical_challenger" in round1_results and "critical_challenger" not in selected:
            selected.append("critical_challenger")
    elif supports and uncertains:
        selected.append(supports[0])
        selected.append(uncertains[0])
        if "critical_challenger" in round1_results and "critical_challenger" not in selected:
            selected.append("critical_challenger")
    else:
        for key in ["critical_challenger", "financial_advisor", "career_advisor"]:
            if key in round1_results and key not in selected:
                selected.append(key)
            if len(selected) >= 3:
                break

    return selected[:3]


# ---------------------------------------------------------------------------
# Consultation Deliberation Runner
# ---------------------------------------------------------------------------
async def run_meeting(
    meeting_id: str,
    template_type: TemplateType,
    fields: Dict[str, Any],
    cancel_event: Optional[asyncio.Event] = None,
    evidence_pack: Optional[FileEvidencePack] = None,
    web_evidence: Optional[WebEvidencePack] = None,
) -> AsyncGenerator[str, None]:
    """
    Runs a full Mashwara AI consultation:
    1. Initializes ConsultationContext (authoritative language + domain selection)
    2. Emits localized roles event with exact locale metadata
    3. Round 1: Executes all 6 specialists FULLY CONCURRENTLY at T+0
    4. Round 2: Selects 2-3 specialists with material disagreement (or skips if consensus)
    5. Final Synthesis: Lead Advisor generates final report with immutable specialist votes
    """
    t_start = time.perf_counter()
    if cancel_event is None:
        cancel_event = asyncio.Event()

    client = genai.Client()
    user_prompt = fields.get("prompt", "").strip()
    frontend_lang = fields.get("language")

    # 1. Authoritative Language & Routing Resolution
    target_lang, detected_lang = resolve_consultation_language(frontend_lang, user_prompt)
    raw_template_key = template_type.value if hasattr(template_type, "value") else str(template_type)

    # Template handling (Amendment 2):
    # - missing/null/empty -> AUTO
    # - AUTO -> AUTO
    # - known legacy template -> hint
    # - unknown non-empty value -> log warning, safely use AUTO
    known_legacy = {"STARTUP_BOARD", "HIRING_BOARD", "FREELANCER_BOARD", "STUDENT_BOARD", "PRODUCT_BOARD"}
    if not raw_template_key or raw_template_key.strip() in ("", "None", "AUTO"):
        effective_template = TemplateType.AUTO
        template_hint = None
    elif raw_template_key in known_legacy:
        effective_template = TemplateType(raw_template_key)
        template_hint = raw_template_key
    else:
        logger.warning(f"Unknown template '{raw_template_key}' received for meeting {meeting_id}; safely routing via AUTO.")
        effective_template = TemplateType.AUTO
        template_hint = None

    template_key = effective_template.value

    # Format document evidence if present
    evidence_text = ""
    evidence_summary = ""
    if evidence_pack:
        evidence_text = format_evidence_for_prompt(evidence_pack, target_lang)
        evidence_summary = getattr(evidence_pack, "evidence_summary", "") or ""

    # Format web evidence if present
    web_evidence_text = ""
    web_evidence_summary = ""
    if web_evidence and getattr(web_evidence, "used", False):
        web_evidence_text = format_web_evidence_for_prompt(web_evidence, target_lang)
        web_evidence_summary = getattr(web_evidence, "evidence_summary", "") or ""

    # Combine file and web evidence under distinct untrusted delimiters
    combined_evidence_text = ""
    if evidence_text and web_evidence_text:
        combined_evidence_text = f"{evidence_text}\n\n{web_evidence_text}"
    elif evidence_text:
        combined_evidence_text = evidence_text
    elif web_evidence_text:
        combined_evidence_text = web_evidence_text

    yield json.dumps({"type": "phase", "phase": "routing", "status": "started"})
    # Run decision router (pure functional, timeout-bounded)
    routing_result = await route_consultation_council(
        user_prompt=user_prompt,
        target_lang=target_lang,
        template_hint=template_hint,
        timeout_seconds=5.0,
        document_summary=evidence_summary if evidence_summary else None,
        web_evidence_summary=web_evidence_summary if web_evidence_summary else None,
    )

    council_role_keys = routing_result.selected_roles
    dynamic_defs = routing_result.dynamic_role_defs

    # Structured observability logging (Amendment 4 & prompt item 21)
    logger.info(
        f"[Mashwara Routing] meeting={meeting_id} hint={template_hint} "
        f"fallback={routing_result.is_fallback} "
        f"primary_dim={routing_result.primary_dimension} "
        f"roles={council_role_keys} dynamic_count={len(dynamic_defs)} "
        f"duration={routing_result.routing_duration_ms:.2f}ms"
    )

    domain = routing_result.primary_dimension
    secondary_domains = routing_result.secondary_dimensions
    yield json.dumps({
        "type": "phase",
        "phase": "routing",
        "status": "completed",
        "data": {
            "decision_type": routing_result.decision_type,
            "primary_dimension": domain,
            "secondary_dimensions": secondary_domains,
            "stakes": routing_result.stakes,
            "expertise_needed": routing_result.expertise_needed,
            "is_fallback": routing_result.is_fallback,
        },
    })

    context = ConsultationContext(
        language=target_lang,
        detected_language=detected_lang,
        domain=domain,
        user_message=user_prompt,
        secondary_domains=secondary_domains,
        template_hint=template_hint,
    )

    # 2. Build and Emit Localized Roles Event
    roles_info = []
    for rk in council_role_keys:
        if rk in dynamic_defs:
            dyn = dynamic_defs[rk]
            name_d = dyn.get("name", {})
            title_d = dyn.get("title", {})
            desc_d = dyn.get("description", {})
            roles_info.append({
                "key": rk,
                "role_id": rk,
                "name": name_d.get(target_lang, name_d.get("en", rk)),
                "title": title_d.get(target_lang, title_d.get("en", "")),
                "description": desc_d.get(target_lang, desc_d.get("en", "")),
                "icon": dyn.get("icon", "🛡️"),
                "color": dyn.get("color", "from-slate-500 to-slate-700"),
                "is_moderator": False,
                "is_dynamic": True,
            })
        else:
            meta = ROLE_METADATA.get(rk, ROLE_METADATA["career_advisor"])
            lang_data = meta.get(target_lang, meta.get("en", {}))
            roles_info.append({
                "key": rk,
                "role_id": rk,
                "name": lang_data.get("name", rk),
                "title": lang_data.get("title", ""),
                "description": lang_data.get("description", ""),
                "icon": meta.get("icon", "👔"),
                "color": meta.get("color", "from-blue-500 to-blue-700"),
                "is_moderator": False,
                "is_dynamic": False,
            })

    # Lead Advisor / Moderator
    lead_meta = ROLE_METADATA["lead_advisor"]
    lead_lang = lead_meta.get(target_lang, lead_meta["en"])
    lead_role_info = {
        "key": "lead_advisor",
        "role_id": "lead_advisor",
        "name": lead_lang.get("name", "Lead Advisor"),
        "title": lead_lang.get("title", "Lead Advisor"),
        "description": lead_lang.get("description", ""),
        "icon": lead_meta.get("icon", "⚖️"),
        "color": lead_meta.get("color", "from-indigo-500 to-indigo-700"),
        "is_moderator": True,
        "is_dynamic": False,
    }
    roles_info.append(lead_role_info)

    yield json.dumps({"type": "roles", "data": roles_info})
    yield json.dumps({"type": "phase", "phase": "independent_analysis", "status": "started"})

    # Emit evidence pack if present
    if evidence_pack:
        ev_data = evidence_pack.to_dict() if hasattr(evidence_pack, "to_dict") else (evidence_pack.model_dump() if hasattr(evidence_pack, "model_dump") else evidence_pack)
        yield json.dumps({"type": "evidence", "data": ev_data})

    # Emit web evidence pack if present
    if web_evidence and getattr(web_evidence, "used", False):
        web_ev_data = web_evidence.to_dict() if hasattr(web_evidence, "to_dict") else web_evidence
        yield json.dumps({"type": "web_evidence", "data": web_ev_data})

    # Queue for streaming chunks and status messages
    queue: asyncio.Queue = asyncio.Queue()

    def get_role_display_name(rk: str) -> str:
        if rk in dynamic_defs:
            name_d = dynamic_defs[rk].get("name", {})
            return name_d.get(target_lang, name_d.get("en", rk))
        return ROLE_METADATA.get(rk, {}).get(target_lang, {}).get("name", rk)

    # -----------------------------------------------------------------------
    # Specialist Execution Helper (with short bounded retries)
    # -----------------------------------------------------------------------
    async def call_specialist_stream(role_key: str, prompt: str, system_inst: str, model_id: str, max_tokens: int) -> str:
        max_retries = 2
        for attempt in range(max_retries + 1):
            if cancel_event.is_set():
                return ""
            try:
                contents = [genai_types.Content(role="user", parts=[genai_types.Part.from_text(text=prompt)])]
                stream = await client.aio.models.generate_content_stream(
                    model=model_id,
                    contents=contents,
                    config=genai_types.GenerateContentConfig(
                        system_instruction=system_inst,
                        temperature=0.6,
                        max_output_tokens=max_tokens,
                    )
                )

                full_text = ""
                async for chunk in stream:
                    if cancel_event.is_set():
                        break
                    if chunk.text:
                        full_text += chunk.text
                        await queue.put({"type": "chunk", "agent": role_key, "text": chunk.text})

                return full_text

            except Exception as e:
                logger.warning(f"Error calling {role_key} on {model_id} (attempt {attempt+1}/{max_retries+1}): {e}")
                if attempt < max_retries and not cancel_event.is_set():
                    await asyncio.sleep(1.0 * (attempt + 1))
                else:
                    logger.error(f"Specialist {role_key} permanently failed: {e}")
                    return ""

        return ""

    # -----------------------------------------------------------------------
    # ROUND 1: All 6 Specialists Launch FULLY CONCURRENTLY at T+0
    # -----------------------------------------------------------------------
    t_r1_start = time.perf_counter()
    logger.info(f"[Mashwara] Starting Round 1: 6 concurrent specialists on {SPECIALIST_MODEL} | meeting={meeting_id}")

    # Emit initial status for all 6 specialists
    for rk in council_role_keys:
        await queue.put({"type": "status", "agent": rk, "status": "thinking", "message": ""})

    async def _run_single_specialist_round1(rk: str) -> Tuple[str, Optional[Dict[str, Any]]]:
        dyn_def = dynamic_defs.get(rk)
        sys_prompt = get_specialist_prompt(rk, target_lang, dynamic_role_def=dyn_def)
        ev_clause = f"\n\n{combined_evidence_text}" if combined_evidence_text else ""
        user_msg = f"Mashwara Request:\n{user_prompt}{ev_clause}\n\nProvide your independent assessment and structured JSON."
        raw_text = await call_specialist_stream(rk, user_msg, sys_prompt, SPECIALIST_MODEL, SPECIALIST_TOKENS)
        if not raw_text:
            if not cancel_event.is_set():
                await queue.put({"type": "status", "agent": rk, "status": "error", "message": "This specialist could not complete the analysis."})
            return rk, None
        parsed = parse_specialist_output(raw_text)

        # Build concise public reasoning summary (2-4 bullets) from explicit structured rationale
        reasoning_bullets = []
        for r in parsed.get("rationale", [])[:2]:
            if r and isinstance(r, str):
                cleaned = r.strip().lstrip("-•* ")
                if cleaned:
                    reasoning_bullets.append(f"• {cleaned}")
        if parsed.get("key_concern"):
            kc = parsed["key_concern"].strip().lstrip("-•* ")
            if kc:
                reasoning_bullets.append(f"• {kc}")
        if parsed.get("assumptions") and len(reasoning_bullets) < 4:
            for asm in parsed["assumptions"][:1]:
                if asm and isinstance(asm, str):
                    cleaned_asm = asm.strip().lstrip("-•* ")
                    if cleaned_asm:
                        reasoning_bullets.append(f"• {cleaned_asm}")

        reasoning_summary = "\n".join(reasoning_bullets) if reasoning_bullets else ""

        await queue.put({
            "type": "final",
            "agent": rk,
            "text": parsed["clean_text"],
            "thinking": reasoning_summary
        })
        await queue.put({"type": "status", "agent": rk, "status": "done", "message": ""})
        return rk, parsed

    async def run_single_specialist_round1(rk: str) -> Tuple[str, Optional[Dict[str, Any]]]:
        try:
            return await _run_single_specialist_round1(rk)
        except Exception as exc:
            logger.exception("Round 1 processing failed for %s: %s", rk, exc)
            if not cancel_event.is_set():
                await queue.put({"type": "status", "agent": rk, "status": "error", "message": "This specialist could not complete the analysis."})
            return rk, None

    # Launch all 6 concurrently without delay or staggering
    r1_tasks = [asyncio.create_task(run_single_specialist_round1(rk)) for rk in council_role_keys]

    # Concurrent Consumer Loop for streaming events while Round 1 executes
    completed_r1 = 0
    round1_results: Dict[str, Dict[str, Any]] = {}

    async def r1_stream_consumer():
        nonlocal completed_r1
        while completed_r1 < len(council_role_keys) and not cancel_event.is_set():
            try:
                evt = await asyncio.wait_for(queue.get(), timeout=90.0)
            except asyncio.TimeoutError:
                break
            if evt.get("type") == "status" and evt.get("status") in ("done", "error"):
                completed_r1 += 1
            yield json.dumps(evt)

    async for evt_json in r1_stream_consumer():
        yield evt_json

    # Await all task results safely
    r1_raw_results = await asyncio.gather(*r1_tasks, return_exceptions=True)
    for res in r1_raw_results:
        if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
            rk, parsed = res
            round1_results[rk] = parsed
        elif isinstance(res, Exception):
            logger.error(f"Round 1 task exception: {res}")

    t_r1_duration = time.perf_counter() - t_r1_start
    logger.info(f"[Mashwara] Round 1 completed in {t_r1_duration:.2f}s | Results: {len(round1_results)}")
    failed_r1_roles = [rk for rk in council_role_keys if rk not in round1_results]
    yield json.dumps({
        "type": "phase",
        "phase": "independent_analysis",
        "status": "failed" if not round1_results else "partial" if failed_r1_roles else "completed",
        "failed_roles": failed_r1_roles,
    })

    if cancel_event.is_set():
        return
    if not round1_results:
        yield json.dumps({"type": "error", "message": "No specialist could complete an analysis. Please try again."})
        return

    # -----------------------------------------------------------------------
    # ROUND 2: Selective Deliberation & Rebuttal (2-3 specialists or skipped)
    # -----------------------------------------------------------------------
    t_r2_start = time.perf_counter()
    rebuttal_keys = select_rebuttal_specialists(round1_results)
    if rebuttal_keys:
        yield json.dumps({"type": "phase", "phase": "rebuttal", "status": "started", "roles": rebuttal_keys})
    else:
        yield json.dumps({"type": "phase", "phase": "rebuttal", "status": "skipped", "reason": "consensus_or_no_candidates"})
    final_votes: Dict[str, Dict[str, Any]] = {}

    # Initialize final votes with Round 1 positions
    for rk, r1 in round1_results.items():
        vote_token = "YES" if r1["position"] == "support" else ("NO" if r1["position"] == "oppose" else "DEFER")
        final_votes[rk] = {
            "vote": vote_token,
            "confidence": r1["confidence"],
            "confidence_reported": bool(r1.get("confidence_reported")),
            "position": r1["position"],
        }

    round2_rebuttals: Dict[str, Dict[str, Any]] = {}
    failed_r2_roles: List[str] = []

    if rebuttal_keys and not cancel_event.is_set():
        logger.info(f"[Mashwara] Starting Round 2 Deliberation with {len(rebuttal_keys)} specialists: {rebuttal_keys} on {DELIBERATION_MODEL}")
        
        # Build compact digest of Round 1
        digest_lines = []
        for rk, r1 in round1_results.items():
            name = get_role_display_name(rk)
            digest_lines.append(f"- {name} ({rk}): {r1['position'].upper()} ({r1['confidence']}%) | Concern: {r1.get('key_concern', 'None')}")
        peer_summary = "\n".join(digest_lines)

        for rk in rebuttal_keys:
            await queue.put({
                "type": "status",
                "agent": rk,
                "status": "thinking",
                "message": "🔄 Deliberating with colleagues..." if target_lang != "ur" else "🔄 ساتھی مشیروں کے دلائل کا جائزہ لے رہے ہیں..."
            })

        async def _run_single_rebuttal(rk: str) -> Tuple[str, Optional[Dict[str, Any]]]:
            dyn_def = dynamic_defs.get(rk)
            reb_prompt = get_rebuttal_prompt(rk, target_lang, peer_summary, dynamic_role_def=dyn_def)
            ev_clause = f"\n\n{combined_evidence_text}" if combined_evidence_text else ""
            user_msg = f"User situation:\n{user_prompt}{ev_clause}\n\nPresent your rebuttal and final revised position."
            raw_text = await call_specialist_stream(rk, user_msg, reb_prompt, DELIBERATION_MODEL, REBUTTAL_TOKENS)
            if not raw_text:
                if not cancel_event.is_set():
                    await queue.put({"type": "status", "agent": rk, "status": "error", "message": "The rebuttal response could not be completed."})
                return rk, None
            r1_orig = round1_results.get(rk, {})
            parsed = parse_rebuttal_output(raw_text, r1_orig.get("position", "uncertain"), r1_orig.get("confidence", 65))

            # Update final vote for participating specialist
            vote_tok = "YES" if parsed["final_position"] == "support" else ("NO" if parsed["final_position"] == "oppose" else "DEFER")
            final_votes[rk] = {
                "vote": vote_tok,
                "confidence": parsed["final_confidence"],
                "confidence_reported": bool(parsed.get("confidence_reported")),
                "position": parsed["final_position"],
            }

            # Build revised concise reasoning summary
            r2_bullets = []
            if parsed.get("rebuttal"):
                reb = parsed["rebuttal"].strip().lstrip("-•* ")
                if reb:
                    r2_bullets.append(f"• {reb}")
            if parsed.get("changed_mind_on"):
                cmo = parsed["changed_mind_on"].strip().lstrip("-•* ")
                if cmo:
                    r2_bullets.append(f"• {cmo}")
            
            orig_r1 = round1_results.get(rk, {})
            orig_bullets = []
            for r in orig_r1.get("rationale", [])[:1]:
                if r and isinstance(r, str):
                    c = r.strip().lstrip("-•* ")
                    if c:
                        orig_bullets.append(f"• {c}")
            
            combined_summary = "\n".join(orig_bullets + r2_bullets) if (orig_bullets or r2_bullets) else ""

            await queue.put({
                "type": "final",
                "agent": rk,
                "text": f"{round1_results.get(rk, {}).get('clean_text', '')}\n\n**Rebuttal / Final View:**\n{parsed['clean_text']}",
                "thinking": combined_summary
            })
            await queue.put({"type": "status", "agent": rk, "status": "done", "message": ""})
            return rk, parsed

        async def run_single_rebuttal(rk: str) -> Tuple[str, Optional[Dict[str, Any]]]:
            try:
                return await _run_single_rebuttal(rk)
            except Exception as exc:
                logger.exception("Round 2 processing failed for %s: %s", rk, exc)
                if not cancel_event.is_set():
                    await queue.put({"type": "status", "agent": rk, "status": "error", "message": "The rebuttal response could not be completed."})
                return rk, None

        # Execute selected rebuttal specialists CONCURRENTLY
        r2_tasks = [asyncio.create_task(run_single_rebuttal(rk)) for rk in rebuttal_keys]
        completed_r2 = 0

        async def r2_stream_consumer():
            nonlocal completed_r2
            while completed_r2 < len(rebuttal_keys) and not cancel_event.is_set():
                try:
                    evt = await asyncio.wait_for(queue.get(), timeout=90.0)
                except asyncio.TimeoutError:
                    break
                if evt.get("type") == "status" and evt.get("status") in ("done", "error"):
                    completed_r2 += 1
                yield json.dumps(evt)

        async for evt_json in r2_stream_consumer():
            yield evt_json

        r2_raw_results = await asyncio.gather(*r2_tasks, return_exceptions=True)
        for res in r2_raw_results:
            if isinstance(res, tuple) and len(res) == 2 and isinstance(res[1], dict):
                rk, parsed = res
                round2_rebuttals[rk] = parsed
            elif isinstance(res, Exception):
                logger.error(f"Round 2 task exception: {res}")

        t_r2_duration = time.perf_counter() - t_r2_start
        logger.info(f"[Mashwara] Round 2 completed in {t_r2_duration:.2f}s")
        failed_r2_roles = [rk for rk in rebuttal_keys if rk not in round2_rebuttals]
        yield json.dumps({
            "type": "phase",
            "phase": "rebuttal",
            "status": "partial" if failed_r2_roles else "completed",
            "roles": rebuttal_keys,
            "failed_roles": failed_r2_roles,
        })
    else:
        logger.info(f"[Mashwara] Round 2 skipped (consensus or empty rebuttal list).")
        t_r2_duration = 0.0

    if cancel_event.is_set():
        return

    yield json.dumps({"type": "phase", "phase": "specialist_votes", "status": "completed"})

    # -----------------------------------------------------------------------
    # LEAD ADVISOR: Final Synthesis with Immutable Specialist Votes
    # -----------------------------------------------------------------------
    t_mod_start = time.perf_counter()
    logger.info(f"[Mashwara] Starting Lead Advisor synthesis on {LEAD_ADVISOR_MODEL}")

    await queue.put({
        "type": "status",
        "agent": "lead_advisor",
        "status": "thinking",
        "message": "⚖️ Synthesizing final consultation..." if target_lang != "ur" else "⚖️ حتمی مشاورتی رپورٹ مرتب ہو رہی ہے..."
    })
    yield json.dumps({"type": "phase", "phase": "lead_synthesis", "status": "started"})

    # Build immutable specialist vote summary
    vote_summary_lines = []
    for rk, vdata in final_votes.items():
        name = get_role_display_name(rk)
        vote_summary_lines.append(f"- {name} ({rk}): Vote={vdata['vote']} (Confidence: {vdata['confidence']}%)")
    immutable_votes_summary = "\n".join(vote_summary_lines)

    # Lead Advisor prompt
    mod_sys_prompt = get_lead_advisor_prompt(target_lang, immutable_votes_summary)
    
    # Contextual synthesis user message
    ev_clause = f"\n\n{combined_evidence_text}" if combined_evidence_text else ""
    mod_user_msg = f"""User Decision Request:
{user_prompt}{ev_clause}

Specialist Analyses (Round 1):
"""
    for rk, r1 in round1_results.items():
        name = get_role_display_name(rk)
        mod_user_msg += f"\n--- {name} ({rk}) ---\n{r1['clean_text']}\n"

    if round2_rebuttals:
        mod_user_msg += "\nRound 2 Deliberation & Rebuttals:\n"
        for rk, r2 in round2_rebuttals.items():
            name = get_role_display_name(rk)
            mod_user_msg += f"\n--- {name} ({rk}) ---\n{r2['clean_text']}\n"

    mod_user_msg += "\nSynthesize the final Mashwara report strictly respecting the specialist votes."

    mod_full_text = await call_specialist_stream("lead_advisor", mod_user_msg, mod_sys_prompt, LEAD_ADVISOR_MODEL, LEAD_ADVISOR_TOKENS)
    if not mod_full_text:
        await queue.put({"type": "status", "agent": "lead_advisor", "status": "error", "message": "The Lead Advisor could not complete the consultation."})
        yield json.dumps({"type": "phase", "phase": "lead_synthesis", "status": "failed"})
        yield json.dumps({"type": "error", "message": "The Lead Advisor could not complete the consultation. Please try again."})
        return
    await queue.put({"type": "status", "agent": "lead_advisor", "status": "done", "message": ""})

    t_mod_duration = time.perf_counter() - t_mod_start
    t_total = time.perf_counter() - t_start

    logger.info(f"[Mashwara Timing] meeting={meeting_id} lang={target_lang} domain={domain} | r1: {t_r1_duration:.2f}s | r2: {t_r2_duration:.2f}s | lead_advisor: {t_mod_duration:.2f}s | total: {t_total:.2f}s")

    # Parse and structure the final report
    parsed_report = _extract_json_block(mod_full_text) or {}
    
    raw_decision = parsed_report.get("final_decision")
    decision_text = str(raw_decision or "").upper()
    if "APPROV" in decision_text or decision_text == "YES":
        final_decision = "APPROVE"
    elif "REJECT" in decision_text or decision_text == "NO":
        final_decision = "REJECT"
    elif "DEFER" in decision_text:
        final_decision = "DEFER"
    else:
        final_decision = None

    raw_confidence = parsed_report.get("confidence_score")
    try:
        conf_score = max(0, min(100, int(raw_confidence))) if isinstance(raw_confidence, (int, float)) and not isinstance(raw_confidence, bool) else None
    except (ValueError, TypeError, OverflowError):
        conf_score = None

    consultation = {
        "status": "partial" if failed_r1_roles or failed_r2_roles else "completed",
        "participants": [
            {
                "role_id": rk,
                "round1": {
                    "position": result.get("position"),
                    "confidence": result.get("confidence") if result.get("confidence_reported") else None,
                    "rationale": result.get("rationale", []),
                    "key_concern": result.get("key_concern", ""),
                    "assumptions": result.get("assumptions", []),
                    "analysis": result.get("clean_text", ""),
                },
                "round2": (
                    {
                        "status": "completed",
                        "challenge_to": round2_rebuttals[rk].get("challenge_to", ""),
                        "rebuttal": round2_rebuttals[rk].get("rebuttal", ""),
                        "changed_mind_on": round2_rebuttals[rk].get("changed_mind_on", ""),
                        "final_position": round2_rebuttals[rk].get("final_position"),
                        "confidence": round2_rebuttals[rk].get("final_confidence") if round2_rebuttals[rk].get("confidence_reported") else None,
                        "analysis": round2_rebuttals[rk].get("clean_text", ""),
                    }
                    if rk in round2_rebuttals
                    else {"status": "failed" if rk in failed_r2_roles else "not_selected"}
                ),
                "vote": final_votes.get(rk, {}).get("vote"),
            }
            for rk, result in round1_results.items()
        ],
        "failed_round1_roles": failed_r1_roles,
        "round2": {
            "status": "skipped" if not rebuttal_keys else "partial" if failed_r2_roles else "completed",
            "selected_roles": rebuttal_keys,
            "failed_roles": failed_r2_roles,
        },
    }

    report_dict = {
        "meeting_id": meeting_id,
        "template": template_key,
        "decision_title": (
            fields.get("decision_title")
            if (fields.get("decision_title") and fields.get("decision_title") != "Mashwara Consultation")
            else ("مشاورتی رپورٹ" if target_lang == "ur" else "Mashwara Consultation")
        ),
        "final_decision": final_decision,
        "confidence_score": conf_score,
        "confidence_reported": conf_score is not None,
        "board_votes": final_votes,
        "debate_summary": parsed_report.get("debate_summary", mod_full_text),
        "final_mashwara": parsed_report.get("final_mashwara", ""),
        "agreement": parsed_report.get("agreement", ""),
        "disagreement": parsed_report.get("disagreement", ""),
        "assumptions": parsed_report.get("assumptions", []),
        "what_would_change": parsed_report.get("what_would_change", ""),
        "key_risks": parsed_report.get("key_risks", []) if isinstance(parsed_report.get("key_risks", []), list) else [],
        "recommended_actions": parsed_report.get("recommended_actions", []) if isinstance(parsed_report.get("recommended_actions", []), list) else [],
        "consultation": consultation,
    }
    if evidence_pack:
        report_dict["evidence_sources"] = [
            {"filename": src.filename, "size_bytes": src.size_bytes} for src in evidence_pack.sources
        ]
    if web_evidence and getattr(web_evidence, "used", False) and getattr(web_evidence, "sources", None):
        report_dict["web_sources"] = [
            {
                "id": s.id,
                "title": s.title,
                "url": s.url,
                "domain": s.domain,
                "source_type": s.source_type,
            }
            for s in web_evidence.sources
        ]
        report_dict["searched_at"] = getattr(web_evidence, "searched_at", None)

    yield json.dumps({"type": "phase", "phase": "lead_synthesis", "status": "completed"})
    yield json.dumps({"type": "report", "data": report_dict})
    yield json.dumps({"type": "done"})


# ---------------------------------------------------------------------------
# Output Parser Function for Legacy Callers
# ---------------------------------------------------------------------------
def _parse_moderator_output(
    raw_output: str,
    meeting_id: str,
    template_type: TemplateType,
    decision_title: str,
    config: dict,
) -> Dict[str, Any]:
    """Parse moderator output with legacy compatibility."""
    parsed = _extract_json_block(raw_output) or {}
    template_key = template_type.value if hasattr(template_type, "value") else str(template_type)

    confidence = parsed.get("confidence_score")
    confidence_reported = isinstance(confidence, (int, float)) and not isinstance(confidence, bool)
    if confidence_reported:
        confidence = max(0, min(100, int(confidence)))
    else:
        confidence = None

    return {
        "meeting_id": meeting_id,
        "template": template_key,
        "decision_title": decision_title,
        "final_decision": parsed.get("final_decision"),
        "confidence_score": confidence,
        "confidence_reported": confidence_reported,
        "board_votes": parsed.get("board_votes", {}),
        "key_risks": parsed.get("key_risks", []) if isinstance(parsed.get("key_risks", []), list) else [],
        "recommended_actions": parsed.get("recommended_actions", []) if isinstance(parsed.get("recommended_actions", []), list) else [],
        "debate_summary": parsed.get("debate_summary", raw_output[:1000]),
    }
