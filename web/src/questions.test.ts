import { test } from "node:test";
import assert from "node:assert/strict";
import { answerAction, answersOf, questionsOf, type Question } from "./questions.ts";

const qs: Question[] = [
  { question: "Color?", options: [{ label: "Red" }, { label: "Green" }] },
  { question: "Pets?", multiSelect: true, options: [{ label: "Cat" }, { label: "Dog" }] },
];
const tool = { name: "AskUserQuestion", input: { questions: qs } };

test("finds the questions only in AskUserQuestion", () => {
  assert.equal(questionsOf(tool), qs);
  assert.equal(questionsOf({ name: "Bash", input: { questions: qs } }), null);
  assert.equal(questionsOf(null), null);
});

test("types option numbers when every answer is a listed option", () => {
  assert.deepEqual(answerAction("a", tool, qs, [["Green"], ["Cat", "Dog"]]), { type: "answer", agent: "a", pending_tool: tool, picks: [[2], [1, 2]] });
});

test("replies with text when an answer is free text", () => {
  assert.deepEqual(answerAction("a", tool, qs, [["Red"], ["Cat", "Hamster"]]), { type: "reply", agent: "a", text: "My answers: Color? → Red Pets? → Cat, Hamster" });
});

test("reads the answers from the tool result", () => {
  const text = 'Your questions have been answered: "Color?"="Red", "Pets?"="Cat, Dog". You can now continue with these answers in mind.';
  assert.deepEqual([...answersOf(text)], [["Color?", "Red"], ["Pets?", "Cat, Dog"]]);
});
