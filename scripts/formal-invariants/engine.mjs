// Node 24. States are immutable JSON records. Array order is significant.
function key(value) {
  if (value === null || typeof value === "boolean" || typeof value === "string" ||
      Number.isFinite(value)) return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + Array.from(value, key).join(",") + "]";
  if (typeof value !== "object" || Object.getPrototypeOf(value) !== Object.prototype)
    throw new TypeError("Expected a finite JSON state");
  return "{" + Object.keys(value).sort().map(k => JSON.stringify(k) + ":" + key(value[k])).join(",") + "}";
}

function freeze(value) {
  if (value && typeof value === "object") {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
}

function path(node) {
  const result = [];
  for (; node; node = node.parent) result.push(node);
  return result.reverse();
}

function diagram(spec, violations, sample) {
  const lines = ["stateDiagram-v2"];
  const nodes = new Set();
  const clean = label => String(label).replace(/[^\p{L}\p{N} .,_=+-]/gu, " ").slice(0, 100);
  function describe(node) {
    if (nodes.has(node)) return;
    nodes.add(node);
    lines.push('  state "' + clean(spec.stateLabel?.(node.state) ?? key(node.state)) + '" as S' + node.id);
  }
  function edge(from, to, label) {
    if (from) describe(from);
    describe(to);
    lines.push("  " + (from ? "S" + from.id : "[*]") + " --> S" + to.id + " : " + clean(label));
  }
  for (const [id, end] of violations) {
    for (const node of path(end)) edge(node.parent, node, node.label);
    lines.push("  S" + end.id + " --> [*] : violation " + clean(id));
  }
  if (!violations.size) for (const args of sample) edge(...args);
  return [...new Set(lines)].join("\n");
}

function explore(spec, actions) {
  const { maxStates = 100000, maxDepth = Infinity } = spec.bounds ?? {};
  const seen = new Map(), queue = [], violations = new Map(), sample = [];
  let truncated = false, exploredTransitions = 0;
  function visit(state, parent, action, label) {
    const hash = key(state);
    let node = seen.get(hash);
    if (!node) {
      const depth = parent ? parent.depth + 1 : 0;
      if (depth > maxDepth || queue.length >= maxStates) {
        truncated = true;
        return;
      }
      node = { state: freeze(state), parent, action, label, depth, id: queue.length };
      seen.set(hash, node);
      queue.push(node);
    }
    if (sample.length < 18) sample.push([parent, node, label]);
  }
  const roots = spec.initialStates();
  if (!roots.length) throw new Error("Missing initial states");
  for (const state of roots) visit(state, null, "initial", "Initial");
  for (const node of queue) {
    for (const inv of spec.invariants) {
      if (!violations.has(inv.id) && !inv.check(node.state)) violations.set(inv.id, node);
    }
    for (const action of actions) {
      if (!action.enabled(node.state)) continue;
      const next = action.step(node.state);
      for (const state of Array.isArray(next) ? next : [next]) {
        exploredTransitions++;
        visit(state, node, action.name, action.label);
      }
    }
  }
  const invariants = spec.invariants.map(inv => {
    const end = violations.get(inv.id);
    return {
      id: inv.id, name: inv.name, harm: inv.harm,
      status: end ? "COUNTEREXAMPLE" : truncated ? "BOUND_REACHED" : "PROVED",
      trace: path(end).map(({ action, label, state }) => ({ action, label, state })),
    };
  });
  return { exploredStates: queue.length, exploredTransitions, truncated, invariants,
    mermaid: diagram(spec, violations, sample) };
}

export function checkModel(spec) {
  const result = explore(spec, spec.actions);
  const mutantChecks = (spec.mutants ?? []).map(({ name, targetInvariantId, actions }) => {
    const target = spec.invariants.find(i => i.id === targetInvariantId);
    if (!target) throw new Error("Unknown mutant target: " + targetInvariantId);
    const [check] = explore({ ...spec, invariants: [target] }, actions).invariants;
    return { name, targetInvariantId, caught: check.status === "COUNTEREXAMPLE", trace: check.trace };
  });
  return { ...result, mutantChecks };
}
