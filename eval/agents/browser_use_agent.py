"""Run one task with Browser Use (open source, 1.x) on a Claude model, attached to a
browser the harness launched (so the harness can record screenshots for the judge).

usage: python browser_use_agent.py <spec.json> <out.json>
spec: {task, start_url, cdp_url, model, reasoning, max_steps, timeout_s}
"""
import asyncio
import json
import sys
import time


async def main(spec_path: str, out_path: str) -> None:
    spec = json.load(open(spec_path))
    from browser_use import Agent, Browser, ChatAnthropic

    started = time.monotonic()
    out = {"answer": None, "steps": 0, "usage": {}, "cost_usd": None, "status": "error", "error": None, "history": []}
    try:
        agent = Agent(
            f"{spec['task']}\nStart at {spec['start_url']}. Today is {spec['today']}.",
            llm=ChatAnthropic(spec["model"]),
            browser=Browser(cdp_url=spec["cdp_url"]),
            reasoning=spec.get("reasoning"),
            judge=False,  # the benchmark judge scores the run; skip Browser Use's own extra judge call
        )
        r = await agent.run(max_steps=spec["max_steps"], timeout=spec["timeout_s"])
        out.update(
            answer=r.final_result(),
            steps=r.steps,
            usage=dict(r.usage),
            cost_usd=r.cost_usd,
            status=r.status,
            error=r.error,
        )
        # Action history for logs: the tool calls in the transcript.
        for m in r.messages:
            for p in getattr(m, "parts", []):
                if getattr(p, "part_kind", "") == "tool-call":
                    args = p.args if isinstance(p.args, str) else json.dumps(p.args)
                    out["history"].append(f"{p.tool_name} {args[:300]}")
    except Exception as e:  # report, never crash the harness
        out["error"] = f"{type(e).__name__}: {e}"[:500]
    out["wall_s"] = time.monotonic() - started
    json.dump(out, open(out_path, "w"))


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1], sys.argv[2]))
