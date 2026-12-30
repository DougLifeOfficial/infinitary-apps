import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecordConnections } from "./RecordConnections";

/** INAF-20 finding `captain-remove-is-missing`: the captain takes a connection back from the task's page, by keyboard too. */
describe("the task page's connections", () => {
  it("gives each connection its own real, named Remove button the keyboard reaches", () => {
    const html = renderToStaticMarkup(
      <RecordConnections
        taskId="t-docs"
        entries={[
          {
            connection: "mcp-work-notes",
            name: "Work notes",
            actions: "reads",
            by: "firstmate",
            why: "Brief",
            at: 1,
          },
          {
            connection: "mcp-calendar",
            name: "Calendar",
            actions: "named",
            named: ["list_events"],
            by: "firstmate",
            why: "Brief",
            at: 2,
          },
        ]}
      />,
    );
    const buttons = [...html.matchAll(/<button[^>]*>/g)].map((hit) => hit[0]);
    expect(buttons).toHaveLength(2);
    expect(buttons[0]).toContain('aria-label="Remove Work notes from this task"');
    expect(buttons[1]).toContain('aria-label="Remove Calendar from this task"');
    expect(buttons.join("")).not.toContain("tabindex");
    expect(html).toContain("Work notes, reads only");
  });
});
