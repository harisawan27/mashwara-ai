"""Focused, provider-free tests for consultation stream workflow semantics."""

import asyncio
import json
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from agents import _parse_moderator_output, parse_rebuttal_output, parse_specialist_output, run_meeting
from agents.decision_router import RoutingResult
from templates.board_templates import TemplateType


ROLE_KEYS = [
    "career_advisor",
    "financial_advisor",
    "risk_analyst",
    "critical_challenger",
    "family_constraint_advisor",
    "practical_advisor",
]


class FakeModels:
    def __init__(self, positions, empty_roles=(), empty_r2_roles=(), lead_payload=None):
        self.positions = positions
        self.empty_roles = set(empty_roles)
        self.empty_r2_roles = set(empty_r2_roles)
        self.lead_payload = lead_payload

    async def generate_content_stream(self, model, contents, config):
        instruction = config.system_instruction
        role_key = instruction.split(":", 1)[-1]
        if model == "lead":
            text = json.dumps(self.lead_payload or {
                "final_decision": "APPROVE",
                "confidence_score": 76,
                "debate_summary": "The council reviewed the decision.",
                "final_mashwara": "Proceed with a measured pilot.",
                "recommended_actions": ["Review after 30 days."],
                "key_risks": ["Execution risk"],
            })
        elif model == "r2":
            if role_key in self.empty_r2_roles:
                text = ""
            else:
                text = json.dumps({
                    "final_position": self.positions.get(role_key, "support"),
                    "final_confidence": 72,
                    "rebuttal": "Consider the counterargument.",
                    "clean_text": f"Rebuttal from {role_key}.",
                })
        elif role_key in self.empty_roles:
            text = ""
        else:
            text = json.dumps({
                "position": self.positions.get(role_key, "support"),
                "confidence": 80,
                "rationale": [f"Reason from {role_key}"],
                "key_concern": "Test concern",
                "assumptions": [],
            })

        async def chunks():
            if text:
                yield SimpleNamespace(text=text)

        return chunks()


class ConsultationStreamTests(unittest.IsolatedAsyncioTestCase):
    async def collect(self, positions, empty_roles=(), empty_r2_roles=(), lead_payload=None):
        model = FakeModels(positions, empty_roles, empty_r2_roles, lead_payload)
        fake_client = SimpleNamespace(aio=SimpleNamespace(models=model))
        route = RoutingResult(
            selected_roles=ROLE_KEYS,
            primary_dimension="career",
            secondary_dimensions=["finance"],
            decision_type="career decision",
            expertise_needed=["financial planning"],
        )
        patches = (
            patch("agents.genai.Client", return_value=fake_client),
            patch("agents.route_consultation_council", new=AsyncMock(return_value=route)),
            patch("agents.resolve_consultation_language", return_value=("en", "en")),
            patch("agents.get_specialist_prompt", side_effect=lambda role, *args, **kwargs: f"r1:{role}"),
            patch("agents.get_rebuttal_prompt", side_effect=lambda role, *args, **kwargs: f"r2:{role}"),
            patch("agents.get_lead_advisor_prompt", return_value="lead:lead_advisor"),
            patch("agents.SPECIALIST_MODEL", "r1"),
            patch("agents.DELIBERATION_MODEL", "r2"),
            patch("agents.LEAD_ADVISOR_MODEL", "lead"),
        )
        with patches[0], patches[1], patches[2], patches[3], patches[4], patches[5], patches[6], patches[7], patches[8]:
            raw_events = [event async for event in run_meeting(
                meeting_id="test-meeting",
                template_type=TemplateType.AUTO,
                fields={"prompt": "Should I take this decision?", "language": "en"},
                cancel_event=asyncio.Event(),
            )]
        return [json.loads(event) for event in raw_events]

    async def test_consensus_reports_round_two_skipped_and_ends_with_done(self):
        events = await self.collect({key: "support" for key in ROLE_KEYS})
        phases = [event for event in events if event.get("type") == "phase"]
        self.assertEqual(phases[0]["phase"], "routing")
        self.assertEqual(phases[1]["phase"], "routing")
        self.assertEqual(phases[1]["data"]["primary_dimension"], "career")
        self.assertEqual(next(event for event in events if event.get("type") == "roles")["data"][0]["key"], ROLE_KEYS[0])
        self.assertTrue(any(event.get("phase") == "rebuttal" and event.get("status") == "skipped" for event in phases))
        self.assertTrue(any(event.get("phase") == "specialist_votes" and event.get("status") == "completed" for event in phases))
        self.assertTrue(any(event.get("type") == "report" for event in events))
        report = next(event["data"] for event in events if event.get("type") == "report")
        self.assertEqual(report["consultation"]["round2"]["status"], "skipped")
        self.assertEqual(len(report["consultation"]["participants"]), len(ROLE_KEYS))
        self.assertTrue(report["confidence_reported"])
        self.assertEqual(events[-1], {"type": "done"})

    async def test_rebuttal_round_and_lead_synthesis_are_real_ordered_stages(self):
        positions = {key: "support" for key in ROLE_KEYS}
        positions[ROLE_KEYS[1]] = "oppose"
        events = await self.collect(positions)
        phases = [event for event in events if event.get("type") == "phase"]
        sequence = [(event["phase"], event.get("status")) for event in phases]
        self.assertIn(("rebuttal", "started"), sequence)
        self.assertIn(("rebuttal", "completed"), sequence)
        self.assertLess(sequence.index(("rebuttal", "completed")), sequence.index(("specialist_votes", "completed")))
        self.assertLess(sequence.index(("specialist_votes", "completed")), sequence.index(("lead_synthesis", "started")))
        self.assertLess(sequence.index(("lead_synthesis", "completed")), len(sequence))
        self.assertEqual(events[-1], {"type": "done"})

    async def test_partial_specialist_failure_is_visible_and_keeps_valid_report(self):
        events = await self.collect({key: "support" for key in ROLE_KEYS}, empty_roles={ROLE_KEYS[0]})
        analysis = next(event for event in events if event.get("type") == "phase" and event.get("phase") == "independent_analysis" and event.get("status") != "started")
        self.assertEqual(analysis["status"], "partial")
        self.assertEqual(analysis["failed_roles"], [ROLE_KEYS[0]])
        self.assertTrue(any(event.get("type") == "status" and event.get("agent") == ROLE_KEYS[0] and event.get("status") == "error" for event in events))
        self.assertFalse(any(event.get("type") == "final" and event.get("agent") == ROLE_KEYS[0] for event in events))
        self.assertTrue(any(event.get("type") == "final" and event.get("agent") == ROLE_KEYS[1] for event in events))
        self.assertTrue(any(event.get("type") == "report" for event in events))
        report = next(event["data"] for event in events if event.get("type") == "report")
        self.assertEqual(report["consultation"]["status"], "partial")
        self.assertEqual(report["consultation"]["failed_round1_roles"], [ROLE_KEYS[0]])
        self.assertEqual(events[-1], {"type": "done"})

    async def test_failed_rebuttal_is_distinguished_from_skipped_rebuttal(self):
        positions = {key: "support" for key in ROLE_KEYS}
        positions[ROLE_KEYS[1]] = "oppose"
        events = await self.collect(positions, empty_r2_roles={ROLE_KEYS[0]})
        rebuttal = [event for event in events if event.get("type") == "phase" and event.get("phase") == "rebuttal"]
        self.assertEqual(rebuttal[0]["status"], "started")
        self.assertEqual(rebuttal[-1]["status"], "partial")
        self.assertIn(ROLE_KEYS[0], rebuttal[-1]["failed_roles"])
        self.assertTrue(any(event.get("type") == "final" and event.get("agent") == ROLE_KEYS[0] for event in events))
        self.assertFalse(any(event.get("type") == "final" and event.get("agent") == ROLE_KEYS[0] and "Rebuttal / Final View" in event.get("text", "") for event in events))
        self.assertTrue(any(event.get("type") == "status" and event.get("agent") == ROLE_KEYS[0] and event.get("status") == "error" for event in events))
        self.assertTrue(any(event.get("type") == "report" for event in events))
        self.assertEqual(events[-1], {"type": "done"})

    async def test_failed_rebuttal_is_recorded_as_failed_in_report_metadata(self):
        positions = {key: "support" for key in ROLE_KEYS}
        positions[ROLE_KEYS[1]] = "oppose"
        events = await self.collect(positions, empty_r2_roles={ROLE_KEYS[0]})
        report = next(event["data"] for event in events if event.get("type") == "report")
        participant = next(item for item in report["consultation"]["participants"] if item["role_id"] == ROLE_KEYS[0])
        self.assertEqual(participant["round2"]["status"], "failed")
        self.assertIn(ROLE_KEYS[0], report["consultation"]["round2"]["failed_roles"])

    def test_confidence_is_marked_only_when_the_model_returns_a_number(self):
        self.assertFalse(parse_specialist_output('{"position":"support"}')['confidence_reported'])
        self.assertTrue(parse_specialist_output('{"position":"support","confidence":81}')['confidence_reported'])
        self.assertFalse(parse_rebuttal_output('{"final_position":"oppose"}', "support", 65)['confidence_reported'])
        self.assertTrue(parse_rebuttal_output('{"final_position":"oppose","final_confidence":73}', "support", 65)['confidence_reported'])

    def test_legacy_report_parser_does_not_make_up_verdict_or_vote_data(self):
        report = _parse_moderator_output("not structured JSON", "meeting", TemplateType.AUTO, "Decision", {"roles": [{"key": ROLE_KEYS[0]}]})
        self.assertIsNone(report["final_decision"])
        self.assertIsNone(report["confidence_score"])
        self.assertFalse(report["confidence_reported"])
        self.assertEqual(report["board_votes"], {})
        self.assertEqual(report["key_risks"], [])
        self.assertEqual(report["recommended_actions"], [])

    async def test_missing_lead_fields_are_not_replaced_with_invented_values(self):
        events = await self.collect(
            {key: "support" for key in ROLE_KEYS},
            lead_payload={"debate_summary": "Some analysis, but no structured verdict."},
        )
        report = next(event["data"] for event in events if event.get("type") == "report")
        self.assertIsNone(report["final_decision"])
        self.assertIsNone(report["confidence_score"])
        self.assertFalse(report["confidence_reported"])
        self.assertEqual(report["key_risks"], [])
        self.assertEqual(report["recommended_actions"], [])

    async def test_total_specialist_failure_emits_error_without_report_or_done(self):
        events = await self.collect({key: "support" for key in ROLE_KEYS}, empty_roles=set(ROLE_KEYS))
        self.assertTrue(any(event.get("type") == "error" for event in events))
        self.assertFalse(any(event.get("type") == "report" for event in events))
        self.assertFalse(any(event.get("type") == "done" for event in events))


if __name__ == "__main__":
    unittest.main()
