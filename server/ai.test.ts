import { describe, expect, test } from "bun:test";
import { parseClaudeOutput, parseCodexOutput } from "./ai";

describe("AI CLI output parsing", () => {
  test("reads Claude's final text, tokens and reported cost", () => {
    const parsed = parseClaudeOutput(JSON.stringify({
      result: "done",
      usage: { input_tokens: 120, output_tokens: 35 },
      total_cost_usd: 0.042,
    }));
    expect(parsed).toEqual({ text: "done", usage: { input: 120, output: 35, cost: 0.042 } });
  });

  test("reads the last Codex agent message and completed-turn usage", () => {
    const parsed = parseCodexOutput([
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "first" } }),
      JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "final" } }),
      JSON.stringify({ type: "turn.completed", usage: { input_tokens: 240, output_tokens: 61 } }),
    ].join("\n"));
    expect(parsed).toEqual({ text: "final", usage: { input: 240, output: 61 } });
  });

  test("keeps plain output when a CLI does not emit structured events", () => {
    expect(parseCodexOutput("plain result").text).toBe("plain result");
    expect(parseClaudeOutput("plain result").text).toBe("plain result");
  });
});
