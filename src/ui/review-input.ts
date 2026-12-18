import type { EditorState } from "../editor/state.ts";
import type { KeyEvent, TspEvent } from "../tsp/types.ts";

export function reviewInputKey(editor: EditorState, key: KeyEvent, multiline = false): void {
  switch (key.name) {
    case "backspace": editor.backspace(key.ctrl || key.alt); break;
    case "delete": editor.deleteForward(key.ctrl || key.alt); break;
    case "left": editor.moveLeft(key.ctrl || key.alt); break;
    case "right": editor.moveRight(key.ctrl || key.alt); break;
    case "home": editor.moveHome(); break;
    case "end": editor.moveEnd(); break;
    default:
      if (key.ctrl && key.name === "z") key.shift ? editor.redo() : editor.undo();
      else if (key.text && !key.ctrl && !key.alt && !key.meta) editor.insert(multiline ? key.text : key.text.replace(/[\r\n]+/g, " "));
  }
}

export function reviewInputEvent(editor: EditorState, ev: TspEvent, multiline = false): void {
  if (ev.ev === "undo") editor.undo();
  if (ev.ev === "edit" && typeof ev.from === "number" && typeof ev.to === "number" &&
      typeof ev.text === "string" && typeof ev.cursor === "number" && typeof ev.len === "number") {
    editor.applyNativeEdit(ev.from, ev.to, multiline ? ev.text : ev.text.replace(/[\r\n]+/g, " "), ev.cursor, ev.len);
  }
}
