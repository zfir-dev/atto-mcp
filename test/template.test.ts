import { describe, expect, it } from "vitest";
import { getPath, renderTemplate, TemplateError } from "../src/template.js";

const ctx = {
  args: { title: "Plan", tags: ["a", "b"] },
  result: { content: [{ type: "text", text: 'Created note n42 {"x":1}' }, { type: "text", text: '{"id":"n7","meta":{"v":2}}' }], structuredContent: { id: "n42", count: 3 } },
};

describe("undo templates", () => {
  it("reads dot and bracket paths", () => {
    expect(getPath(ctx, "args.tags[1]")).toBe("b");
    expect(getPath(ctx, "result.content[0].type")).toBe("text");
    expect(getPath(ctx, "result.nope.deeper")).toBeUndefined();
  });

  it("keeps the type of whole-value templates and interpolates mixed strings", () => {
    expect(renderTemplate({ id: "{{result.structuredContent.id}}", n: "{{ result.structuredContent.count }}", label: "note-{{args.title}}", fixed: true }, ctx)).toEqual({
      id: "n42",
      n: 3,
      label: "note-Plan",
      fixed: true,
    });
  });

  it("supports match and json filters", () => {
    expect(renderTemplate("{{result.content[0].text | match:note (\\w+)}}", ctx)).toBe("n42");
    expect(renderTemplate("{{result.content[1].text | json:meta.v}}", ctx)).toBe(2);
  });

  it("fails loudly on missing values or no match", () => {
    expect(() => renderTemplate("{{result.structuredContent.missing}}", ctx)).toThrow(TemplateError);
    expect(() => renderTemplate("{{result.content[0].text | match:zzz(\\d)}}", ctx)).toThrow(/did not match/);
    expect(() => renderTemplate("{{args.title | shout}}", ctx)).toThrow(/unknown filter/);
  });
});
