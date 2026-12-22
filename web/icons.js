import { agentMark, icon as shapes } from "../client/icons.js";
export { agentName } from "../client/model.js";

const ns = "http://www.w3.org/2000/svg";
function svg(size, children) {
  const node = document.createElementNS(ns, "svg");
  node.setAttribute("viewBox", `0 0 ${size} ${size}`);
  node.setAttribute("aria-hidden", "true");
  for (const [tag, attrs] of children) {
    const child = document.createElementNS(ns, tag);
    for (const [key, value] of Object.entries(attrs))
      child.setAttribute(key, value);
    node.append(child);
  }
  return node;
}
export const icon = (name) => svg(24, shapes(name));
export function agentIcon(id) {
  const mark = agentMark(id);
  if (!mark) return icon("wind");
  const { kind, size, paths } = mark;
  const node = svg(
    size,
    paths.map(({ d, angle }) => [
      "path",
      { d, transform: `rotate(${angle} ${size / 2} ${size / 2})` },
    ]),
  );
  node.setAttribute("class", "agent-icon " + kind);
  return node;
}
