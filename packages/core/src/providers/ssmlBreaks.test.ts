import { describe, expect, it } from "vitest";
import { insertSsmlBreaks } from "./ssmlBreaks";

describe("insertSsmlBreaks", () => {
  it("swaps the long-pause marker for a 500ms SSML break", () => {
    expect(insertSsmlBreaks("hello[[pause:long]]world")).toBe('hello<break time="500ms"/>world');
  });

  it("swaps the short-pause marker for a 250ms SSML break", () => {
    expect(insertSsmlBreaks("hello[[pause:short]]world")).toBe('hello<break time="250ms"/>world');
  });

  it("swaps every occurrence of both markers in one pass", () => {
    expect(insertSsmlBreaks("a[[pause:long]]b[[pause:short]]c[[pause:long]]d")).toBe(
      'a<break time="500ms"/>b<break time="250ms"/>c<break time="500ms"/>d',
    );
  });

  it("leaves text with no markers unchanged", () => {
    expect(insertSsmlBreaks("plain text, no markers here")).toBe("plain text, no markers here");
  });
});
