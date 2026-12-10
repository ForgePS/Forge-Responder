/**
 * Local emulator only (REPORT_AGENTS_AI=sample): a stand-in for the Anthropic client so
 * the report assistant and dispatch audio pages can be tried without an API key. Nothing
 * is sent anywhere; the answers are fixed.
 */

const SAMPLE_EXTRACTION = {
  summary: "Sample result from the local emulator. Engine 1, Ladder 2 and Medic 4 were sent to a structure fire with smoke from the second floor; the fire was knocked down.",
  nature: "Structure fire, smoke from the second floor",
  callKind: "fire",
  address: "412 Oak Street",
  crossStreet: "Maple",
  units: [{ unitId: "Engine 1", firstHeardSeconds: 0 }, { unitId: "Ladder 2", firstHeardSeconds: 1 }, { unitId: "Medic 4", firstHeardSeconds: 2 }],
  times: [
    { event: "dispatched", unitId: "", offsetSeconds: 0, spokenTime: "", quote: "respond to a structure fire" },
    { event: "enroute", unitId: "Engine 1", offsetSeconds: 10, spokenTime: "", quote: "Engine 1 responding" },
    { event: "on_scene", unitId: "Engine 1", offsetSeconds: 95, spokenTime: "", quote: "Engine 1 on scene" },
    { event: "under_control", unitId: "", offsetSeconds: 400, spokenTime: "", quote: "fire is knocked down" },
  ],
  events: [
    { offsetSeconds: 95, description: "Engine 1 arrived: two-story residential, smoke showing from the second floor; established command." },
    { offsetSeconds: 400, description: "Fire knocked down; primary search negative." },
  ],
  uncertain: ["Sample result: the recording was not read."],
};

function lastUserHasToolResult(messages = []) {
  const last = messages[messages.length - 1];
  return Array.isArray(last?.content) && last.content.some((b) => b?.type === "tool_result");
}

const sampleClient = {
  beta: {
    messages: {
      async create(params) {
        if (params.output_config?.format) {
          return { model: "sample", stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(SAMPLE_EXTRACTION) }], usage: {} };
        }
        if (lastUserHasToolResult(params.messages)) {
          return {
            model: "sample",
            stop_reason: "end_turn",
            content: [{ type: "text", text: "Sample assistant (local emulator): I proposed a room-and-contents structure fire. What was the water supply, and were people present?" }],
            usage: {},
          };
        }
        return {
          model: "sample",
          stop_reason: "tool_use",
          content: [
            { type: "tool_use", id: `toolu_sample_${Date.now()}`, name: "propose_changes", input: { changes: [{ field: "core.incident_final_type", op: "set", value: "", values: ["FIRE: STRUCTURE_FIRE: ROOM_AND_CONTENTS_FIRE"], reason: "Sample proposal from the local emulator" }] } },
          ],
          usage: {},
        };
      },
    },
  },
};

module.exports = { sampleClient, SAMPLE_EXTRACTION };
