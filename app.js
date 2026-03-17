const STORAGE_KEY = "truss-local-clone";
let GRID = 200; // mm
const PICK = 12; // px

const state = {
  nodes: [],
  members: [],
  supports: [],
  loads: [],
  measurements: [],
  refs: [],
  result: null,
  selected: {
    nodes: new Set(),
    members: new Set(),
  },
  tool: "select",
  supportType: "pin",
  defaultE: 210000,
  defaultA: 1000,
  showForces: true,
  showDeformed: false,
  snapGrid: true,
  view: {
    scale: 0.35,
    ox: 420,
    oy: 420,
  },
  history: [],
  future: [],
  drag: null,
  hover: null,
};

let nid = 1;
let mid = 1;
let measid = 1;
let refid = 1;

function uidMeasure() { return measid++; }
function uidRef() { return refid++; }

const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");
const hud = document.getElementById("hud");
const statusEl = document.getElementById("status");

const eInput = document.getElementById("eModulus");
const aInput = document.getElementById("area");
const supportTypeInput = document.getElementById("supportType");

const showForcesInput = document.getElementById("showForces");
const showDefInput = document.getElementById("showDeformed");
const snapGridInput = document.getElementById("snapGrid");
const loadFxInput = document.getElementById("loadFx");
const loadFyInput = document.getElementById("loadFy");
const optSecondsInput = document.getElementById("optSeconds");
const optMaxMemberLoadInput = document.getElementById("optMaxMemberLoad");
const maxMemberLengthInput = document.getElementById("maxMemberLength");
const toggleMaxMemberLengthBtn = document.getElementById("toggleMaxMemberLengthBtn");

let maxMemberLengthLocked = false;

const optimizer = {
  running: false,
  frameId: null,
  startMs: 0,
  bestAnalysis: null,
  durationMs: 0,
  movableNodeIds: [],
  maxMemberLoad: 0,
  bestScore: Infinity,
  currentScore: Infinity,
  bestNodePos: null,
  iter: 0,
  accepted: 0,
  currentAnalysis: null,
};

function getSingleSelectedNodeId() {
  if (state.selected.nodes.size !== 1) return null;
  return [...state.selected.nodes][0];
}

function setLoadEditorFromSelection() {
  const nodeId = getSingleSelectedNodeId();
  if (nodeId == null) {
    return;
  }
  const l = loadByNode(nodeId);
  loadFxInput.value = l ? String(Math.round(l.fx)) : "0";
  loadFyInput.value = l ? String(Math.round(l.fy)) : "0";
}

function upsertLoad(nodeId, fx, fy) {
  const existing = loadByNode(nodeId);
  if (existing) {
    existing.fx = fx;
    existing.fy = fy;
  } else {
    state.loads.push({ nodeId, fx, fy });
  }
}

function removeLoad(nodeId) {
  const before = state.loads.length;
  state.loads = state.loads.filter((l) => l.nodeId !== nodeId);
  return state.loads.length !== before;
}

function nearestLoad(world, tolPx = PICK + 4) {
  const p = toScreen(world);
  let best = null;
  let bestD = Infinity;

  for (const l of state.loads) {
    const n = nodeById(l.nodeId);
    if (!n) continue;
    const start = toScreen(n);
    const end = { x: start.x + l.fx / 90, y: start.y - l.fy / 90 };
    const d = pointSegDistSq(p, start, end);
    if (d < bestD) {
      bestD = d;
      best = l;
    }
  }

  if (!best) return null;
  return bestD <= tolPx * tolPx ? best : null;
}

function setStatus(msg, cls = "") {
  statusEl.textContent = msg;
  statusEl.className = cls;
}

const consoleLog = document.getElementById("consoleLog");
function clog(msg, type = "info") {
  const el = document.createElement("div");
  el.className = `clog-${type}`;
  const ts = new Date().toTimeString().slice(0, 8);
  el.textContent = `[${ts}] ${msg}`;
  consoleLog.appendChild(el);
  consoleLog.scrollTop = consoleLog.scrollHeight;
}
document.getElementById("consoleClear").addEventListener("click", () => { consoleLog.innerHTML = ""; });

function uidNode() {
  return nid++;
}

function uidMember() {
  return mid++;
}

function cloneModel() {
  return {
    nodes: state.nodes.map((n) => ({ ...n })),
    members: state.members.map((m) => ({ ...m })),
    supports: state.supports.map((s) => ({ ...s })),
    loads: state.loads.map((l) => ({ ...l })),
    measurements: state.measurements.map((m) => ({ ...m })),
    refs: state.refs.map((r) => ({ ...r })),
    defaultE: state.defaultE,
    defaultA: state.defaultA,
  };
}

function applyModel(model) {
  state.nodes = model.nodes || [];
  state.members = model.members || [];
  state.supports = model.supports || [];
  state.loads = model.loads || [];
  state.measurements = model.measurements || [];
  state.refs = model.refs || [];
  state.defaultE = Number(model.defaultE || 210000);
  state.defaultA = Number(model.defaultA || 1000);
  state.result = null;
  clearSelection();
  eInput.value = state.defaultE;
  aInput.value = state.defaultA;
  nid = Math.max(0, ...state.nodes.map((n) => n.id)) + 1;
  mid = Math.max(0, ...state.members.map((m) => m.id)) + 1;
  measid = Math.max(0, ...state.measurements.map((m) => m.id)) + 1;
  refid = Math.max(0, ...state.refs.map((r) => r.id)) + 1;
}

function clearSelection() {
  state.selected.nodes.clear();
  state.selected.members.clear();
}

function hasSelection() {
  return state.selected.nodes.size > 0 || state.selected.members.size > 0;
}

function selectSingleNode(id) {
  clearSelection();
  state.selected.nodes.add(id);
}

function selectSingleMember(id) {
  clearSelection();
  state.selected.members.add(id);
}

function isNodeSelected(id) {
  return state.selected.nodes.has(id);
}

function isMemberSelected(id) {
  return state.selected.members.has(id);
}

function pushHistory() {
  state.history.push(cloneModel());
  if (state.history.length > 80) {
    state.history.shift();
  }
  state.future = [];
}

function undo() {
  if (!state.history.length) {
    return;
  }
  state.future.push(cloneModel());
  applyModel(state.history.pop());
}

function redo() {
  if (!state.future.length) {
    return;
  }
  state.history.push(cloneModel());
  applyModel(state.future.pop());
}

function saveLocal() {
  const model = cloneModel();
  localStorage.setItem(STORAGE_KEY, JSON.stringify(model));
}

function loadLocal() {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) {
    return;
  }
  try {
    const parsed = JSON.parse(raw);
    applyModel(parsed);
    setStatus("Loaded autosaved model.", "ok");
  } catch {
    setStatus("Failed to parse autosave.", "error");
  }
}

function resize() {
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.max(1, Math.floor(rect.width * window.devicePixelRatio));
  canvas.height = Math.max(1, Math.floor(rect.height * window.devicePixelRatio));
  ctx.setTransform(window.devicePixelRatio, 0, 0, window.devicePixelRatio, 0, 0);
  draw();
}

function toScreen(p) {
  return {
    x: p.x * state.view.scale + state.view.ox,
    y: -p.y * state.view.scale + state.view.oy,
  };
}

function toWorld(x, y) {
  return {
    x: (x - state.view.ox) / state.view.scale,
    y: -(y - state.view.oy) / state.view.scale,
  };
}

function dist2(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return dx * dx + dy * dy;
}

function nearestNode(world, tolPx = PICK) {
  let best = null;
  let bestD = Infinity;
  for (const n of state.nodes) {
    const p = toScreen(n);
    const q = toScreen(world);
    const d = (p.x - q.x) ** 2 + (p.y - q.y) ** 2;
    if (d < bestD) {
      bestD = d;
      best = n;
    }
  }
  if (!best) return null;
  return bestD <= tolPx * tolPx ? best : null;
}

function nearestMember(world, tolPx = PICK) {
  let best = null;
  let bestD = Infinity;
  const w = toScreen(world);
  for (const m of state.members) {
    const a = toScreen(nodeById(m.n1));
    const b = toScreen(nodeById(m.n2));
    const d = pointSegDistSq(w, a, b);
    if (d < bestD) {
      bestD = d;
      best = m;
    }
  }
  return bestD <= tolPx * tolPx ? best : null;
}

function pointSegDistSq(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const wx = p.x - a.x;
  const wy = p.y - a.y;
  const c1 = vx * wx + vy * wy;
  if (c1 <= 0) return (p.x - a.x) ** 2 + (p.y - a.y) ** 2;
  const c2 = vx * vx + vy * vy;
  if (c2 <= c1) return (p.x - b.x) ** 2 + (p.y - b.y) ** 2;
  const t = c1 / c2;
  const x = a.x + t * vx;
  const y = a.y + t * vy;
  return (p.x - x) ** 2 + (p.y - y) ** 2;
}

function nodeById(id) {
  return state.nodes.find((n) => n.id === id);
}

function loadByNode(id) {
  return state.loads.find((l) => l.nodeId === id);
}

function loadByNodeFromLoads(loads, id) {
  return loads.find((l) => l.nodeId === id);
}

function supportByNode(id) {
  return state.supports.find((s) => s.nodeId === id);
}

function maybeSnap(world) {
  if (!state.snapGrid) return world;
  return {
    x: Math.round(world.x / GRID) * GRID,
    y: Math.round(world.y / GRID) * GRID,
  };
}

function clampMemberEndpoint(startNode, worldCandidate) {
  let point = maybeSnap(worldCandidate);
  if (!maxMemberLengthLocked) {
    return point;
  }

  const maxLen = getConfiguredMaxMemberLength();
  if (maxLen == null) {
    return point;
  }

  const dx = point.x - startNode.x;
  const dy = point.y - startNode.y;
  const L = Math.hypot(dx, dy);
  if (L <= maxLen || L < 1e-9) {
    return point;
  }

  const t = maxLen / L;
  return {
    x: startNode.x + dx * t,
    y: startNode.y + dy * t,
  };
}

function getOrCreateNode(world) {
  const snap = maybeSnap(world);
  const found = nearestNode(snap, 10);
  if (found) return found;
  const node = { id: uidNode(), x: snap.x, y: snap.y };
  state.nodes.push(node);
  return node;
}

function hasMember(a, b) {
  return state.members.some(
    (m) => (m.n1 === a && m.n2 === b) || (m.n1 === b && m.n2 === a)
  );
}

function findMember(a, b) {
  return state.members.find(
    (m) => (m.n1 === a && m.n2 === b) || (m.n1 === b && m.n2 === a)
  );
}

function findNodeByCoord(x, y, tol = 1e-6) {
  for (const n of state.nodes) {
    if (Math.abs(n.x - x) <= tol && Math.abs(n.y - y) <= tol) {
      return n;
    }
  }
  return null;
}

function memberLength(m, nodes = state.nodes) {
  const n1 = nodes.find((n) => n.id === m.n1);
  const n2 = nodes.find((n) => n.id === m.n2);
  if (!n1 || !n2) return Infinity;
  return Math.hypot(n2.x - n1.x, n2.y - n1.y);
}

function getConfiguredMaxMemberLength() {
  const v = Number(maxMemberLengthInput.value || 0);
  if (!Number.isFinite(v) || v <= 0) return null;
  return v * 1000; // input is in meters, return mm for internal use
}

function violatesMaxMemberLength(nodes = state.nodes, members = state.members) {
  if (!maxMemberLengthLocked) return false;
  const maxLen = getConfiguredMaxMemberLength();
  if (maxLen == null) return false;
  return members.some((m) => memberLength(m, nodes) > maxLen + 1e-6);
}

function addMember(n1, n2) {
  if (n1 === n2 || hasMember(n1, n2)) return;
  const candidate = {
    id: -1,
    n1,
    n2,
    E: Number(eInput.value || state.defaultE),
    A: Number(aInput.value || state.defaultA),
  };
  if (maxMemberLengthLocked) {
    const maxLen = getConfiguredMaxMemberLength();
    if (maxLen != null && memberLength(candidate) > maxLen + 1e-6) {
      setStatus(`Member exceeds locked max length (${formatLen(maxLen)}).`, "error");
      return;
    }
  }
  state.members.push({
    id: uidMember(),
    n1,
    n2,
    E: candidate.E,
    A: candidate.A,
  });
}

function addMemberWithProps(n1, n2, E, A) {
  if (n1 === n2 || hasMember(n1, n2)) return;
  const candidate = { id: -1, n1, n2, E, A };
  if (maxMemberLengthLocked) {
    const maxLen = getConfiguredMaxMemberLength();
    if (maxLen != null && memberLength(candidate) > maxLen + 1e-6) {
      return;
    }
  }
  state.members.push({
    id: uidMember(),
    n1,
    n2,
    E,
    A,
  });
}

function deleteSelected() {
  if (!hasSelection()) return;
  pushHistory();
  const nodeIds = new Set(state.selected.nodes);
  const memberIds = new Set(state.selected.members);

  // Remove members attached to any selected node.
  for (const m of state.members) {
    if (nodeIds.has(m.n1) || nodeIds.has(m.n2)) {
      memberIds.add(m.id);
    }
  }

  state.nodes = state.nodes.filter((n) => !nodeIds.has(n.id));
  state.members = state.members.filter((m) => !memberIds.has(m.id));
  state.supports = state.supports.filter((s) => !nodeIds.has(s.nodeId));
  state.loads = state.loads.filter((l) => !nodeIds.has(l.nodeId));
  state.measurements = state.measurements.filter((m) => !nodeIds.has(m.n1) && !nodeIds.has(m.n2));

  clearSelection();
  setLoadEditorFromSelection();
  state.result = null;
}

function clearAll() {
  pushHistory();
  state.nodes = [];
  state.members = [];
  state.supports = [];
  state.loads = [];
  state.measurements = [];
  state.result = null;
  clearSelection();
  setLoadEditorFromSelection();
}

function flipLoads() {
  pushHistory();
  state.loads = state.loads.map((l) => ({ ...l, fx: -l.fx, fy: -l.fy }));
}

function triangulate() {
  if (state.nodes.length < 3) return;
  pushHistory();
  const sorted = [...state.nodes].sort((a, b) => a.x - b.x || a.y - b.y);
  for (let i = 0; i < sorted.length - 2; i += 1) {
    addMember(sorted[i].id, sorted[i + 2].id);
  }
}

function mirror(where) {
  if (!state.nodes.length) return;

  let sourceNodeIds = new Set(state.selected.nodes);
  if (state.selected.members.size) {
    for (const m of state.members) {
      if (state.selected.members.has(m.id)) {
        sourceNodeIds.add(m.n1);
        sourceNodeIds.add(m.n2);
      }
    }
  }

  // If nothing is selected, mirror the entire model.
  if (!sourceNodeIds.size) {
    sourceNodeIds = new Set(state.nodes.map((n) => n.id));
  }

  const sourceNodes = state.nodes.filter((n) => sourceNodeIds.has(n.id));
  if (!sourceNodes.length) return;

  pushHistory();
  const xs = sourceNodes.map((n) => n.x);
  const ys = sourceNodes.map((n) => n.y);
  const xMax = Math.max(...xs);
  const yMax = Math.max(...ys);

  const map = new Map();
  for (const n of sourceNodes) {
    const p = where === "right" ? { x: xMax + (xMax - n.x), y: n.y } : { x: n.x, y: yMax + (yMax - n.y) };
    const existing = findNodeByCoord(p.x, p.y, 1e-6);
    if (existing) {
      map.set(n.id, existing.id);
    } else {
      const nn = { id: uidNode(), x: p.x, y: p.y };
      map.set(n.id, nn.id);
      state.nodes.push(nn);
    }
  }

  const oldMembers = state.members.filter(
    (m) => map.has(m.n1) && map.has(m.n2)
  );
  for (const m of oldMembers) {
    addMemberWithProps(map.get(m.n1), map.get(m.n2), m.E, m.A);
  }

  const oldSupports = state.supports.filter((s) => map.has(s.nodeId));
  for (const s of oldSupports) {
    state.supports.push({ nodeId: map.get(s.nodeId), type: s.type });
  }

  const oldLoads = state.loads.filter((l) => map.has(l.nodeId));
  for (const l of oldLoads) {
    const fx = where === "right" ? -l.fx : l.fx;
    const fy = where === "top" ? -l.fy : l.fy;
    const targetNodeId = map.get(l.nodeId);
    const existing = loadByNode(targetNodeId);
    if (existing) {
      existing.fx += fx;
      existing.fy += fy;
    } else {
      state.loads.push({ nodeId: targetNodeId, fx, fy });
    }
  }

  clearSelection();
  for (const id of map.values()) {
    state.selected.nodes.add(id);
  }
}

function mergeCoincidentNodes(tol = 1e-6) {
  if (state.nodes.length < 2) return 0;

  const canonNodes = [];
  const mapOldToNew = new Map();

  for (const n of state.nodes) {
    let canonical = null;
    for (const c of canonNodes) {
      if (Math.abs(c.x - n.x) <= tol && Math.abs(c.y - n.y) <= tol) {
        canonical = c;
        break;
      }
    }
    if (!canonical) {
      canonical = { ...n };
      canonNodes.push(canonical);
    }
    mapOldToNew.set(n.id, canonical.id);
  }

  const mergedCount = state.nodes.length - canonNodes.length;
  if (mergedCount <= 0) return 0;

  state.nodes = canonNodes;

  const memberKey = new Set();
  const mergedMembers = [];
  for (const m of state.members) {
    const n1 = mapOldToNew.get(m.n1);
    const n2 = mapOldToNew.get(m.n2);
    if (n1 == null || n2 == null || n1 === n2) continue;
    const a = Math.min(n1, n2);
    const b = Math.max(n1, n2);
    const key = `${a}|${b}`;
    if (memberKey.has(key)) continue;
    memberKey.add(key);
    mergedMembers.push({ ...m, n1, n2 });
  }
  state.members = mergedMembers;

  const supportMap = new Map();
  const rank = { pin: 3, roller: 2, rollerY: 2 };
  for (const s of state.supports) {
    const nodeId = mapOldToNew.get(s.nodeId);
    if (nodeId == null) continue;
    const prev = supportMap.get(nodeId);
    if (!prev || (rank[s.type] || 1) > (rank[prev.type] || 1)) {
      supportMap.set(nodeId, { nodeId, type: s.type });
    }
  }
  state.supports = [...supportMap.values()];

  const loadMap = new Map();
  for (const l of state.loads) {
    const nodeId = mapOldToNew.get(l.nodeId);
    if (nodeId == null) continue;
    const prev = loadMap.get(nodeId);
    if (prev) {
      prev.fx += l.fx;
      prev.fy += l.fy;
    } else {
      loadMap.set(nodeId, { nodeId, fx: l.fx, fy: l.fy });
    }
  }
  state.loads = [...loadMap.values()];

  const newSelectedNodes = new Set();
  for (const oldId of state.selected.nodes) {
    const nid2 = mapOldToNew.get(oldId);
    if (nid2 != null) newSelectedNodes.add(nid2);
  }
  const newSelectedMembers = new Set();
  for (const m of state.members) {
    if (newSelectedNodes.has(m.n1) && newSelectedNodes.has(m.n2)) {
      newSelectedMembers.add(m.id);
    }
  }
  state.selected.nodes = newSelectedNodes;
  state.selected.members = newSelectedMembers;

  return mergedCount;
}

function drawArrow(from, vec, color = "#d12f2f") {
  const to = { x: from.x + vec.x, y: from.y + vec.y };
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(from.x, from.y);
  ctx.lineTo(to.x, to.y);
  ctx.stroke();

  const ang = Math.atan2(vec.y, vec.x);
  const L = 8;
  ctx.beginPath();
  ctx.moveTo(to.x, to.y);
  ctx.lineTo(to.x - L * Math.cos(ang - 0.45), to.y - L * Math.sin(ang - 0.45));
  ctx.lineTo(to.x - L * Math.cos(ang + 0.45), to.y - L * Math.sin(ang + 0.45));
  ctx.closePath();
  ctx.fill();
}

function drawSupport(n, type) {
  const p = toScreen(n);
  ctx.strokeStyle = "#2f6bcf";
  ctx.fillStyle = "#2f6bcf";
  if (type === "pin") {
    ctx.beginPath();
    ctx.moveTo(p.x - 10, p.y + 10);
    ctx.lineTo(p.x + 10, p.y + 10);
    ctx.lineTo(p.x, p.y);
    ctx.closePath();
    ctx.stroke();
  } else if (type === "roller") {
    ctx.beginPath();
    ctx.moveTo(p.x - 10, p.y + 8);
    ctx.lineTo(p.x + 10, p.y + 8);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x - 5, p.y + 12, 3, 0, Math.PI * 2);
    ctx.arc(p.x + 5, p.y + 12, 3, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(p.x - 8, p.y - 10);
    ctx.lineTo(p.x - 8, p.y + 10);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(p.x - 12, p.y - 5, 3, 0, Math.PI * 2);
    ctx.arc(p.x - 12, p.y + 5, 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawRefs() {
  if (!state.refs.length) return;
  ctx.save();
  ctx.strokeStyle = "#22b8cf";
  ctx.lineWidth = 1.2;
  ctx.setLineDash([8, 5]);
  ctx.globalAlpha = 0.7;
  for (const r of state.refs) {
    const a = toScreen({ x: r.x1, y: r.y1 });
    const b = toScreen({ x: r.x2, y: r.y2 });
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.restore();
}

function drawMeasurements() {
  ctx.save();
  ctx.font = "bold 11px Segoe UI";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const meas of state.measurements) {
    const p1 = { x: meas.x1, y: meas.y1 };
    const p2 = { x: meas.x2, y: meas.y2 };

    const a = toScreen(p1);
    const b = toScreen(p2);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const screenLen = Math.hypot(dx, dy);
    if (screenLen < 1) continue;

    const ux = dx / screenLen;
    const uy = dy / screenLen;
    // perpendicular (rotated 90° CCW)
    const px = -uy;
    const py = ux;
    const offset = 24;

    const da = { x: a.x + px * offset, y: a.y + py * offset };
    const db = { x: b.x + px * offset, y: b.y + py * offset };

    ctx.strokeStyle = "#d97706";
    ctx.fillStyle = "#d97706";
    ctx.lineWidth = 1;

    // Extension lines
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ctx.moveTo(a.x + px * 7, a.y + py * 7);
    ctx.lineTo(da.x + px * 3, da.y + py * 3);
    ctx.moveTo(b.x + px * 7, b.y + py * 7);
    ctx.lineTo(db.x + px * 3, db.y + py * 3);
    ctx.stroke();

    // Dimension line
    ctx.globalAlpha = 1;
    ctx.beginPath();
    ctx.moveTo(da.x, da.y);
    ctx.lineTo(db.x, db.y);
    ctx.stroke();

    // Arrow heads
    const al = 6;
    ctx.beginPath();
    ctx.moveTo(da.x, da.y);
    ctx.lineTo(da.x + ux * al - px * 2.5, da.y + uy * al - py * 2.5);
    ctx.lineTo(da.x + ux * al + px * 2.5, da.y + uy * al + py * 2.5);
    ctx.closePath();
    ctx.fill();

    ctx.beginPath();
    ctx.moveTo(db.x, db.y);
    ctx.lineTo(db.x - ux * al - px * 2.5, db.y - uy * al - py * 2.5);
    ctx.lineTo(db.x - ux * al + px * 2.5, db.y - uy * al + py * 2.5);
    ctx.closePath();
    ctx.fill();

    // Distance text
    const worldDist = Math.hypot(meas.x2 - meas.x1, meas.y2 - meas.y1);
    const text = formatLen(worldDist);
    const mx = (da.x + db.x) / 2;
    const my = (da.y + db.y) / 2;
    const tw = ctx.measureText(text).width;

    ctx.fillStyle = "rgba(255,255,250,0.88)";
    ctx.fillRect(mx - tw / 2 - 3, my - 8, tw + 6, 16);
    ctx.fillStyle = "#92400e";
    ctx.fillText(text, mx, my);
  }

  ctx.restore();
}

function draw() {
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);

  const maxLenForDraw = maxMemberLengthLocked ? getConfiguredMaxMemberLength() : null;
  for (const m of state.members) {
    const n1 = nodeById(m.n1);
    const n2 = nodeById(m.n2);
    if (!n1 || !n2) continue;
    const a = toScreen(n1);
    const b = toScreen(n2);
    const tooLong = maxLenForDraw != null && memberLength(m) > maxLenForDraw + 1e-6;
    ctx.strokeStyle = isMemberSelected(m.id) ? "#f59f00" : tooLong ? "#e03131" : "#222";
    ctx.lineWidth = tooLong ? 3 : 2;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();

    if (state.showForces && state.result?.memberForces) {
      const f = state.result.memberForces[m.id] || 0;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      ctx.fillStyle = f >= 0 ? "#0b8a3a" : "#d22d2d";
      ctx.font = "12px Segoe UI";
      ctx.fillText((f / 1000).toFixed(2) + " kN", mx + 5, my - 5);
    }
  }

  if (state.showDeformed && state.result?.deformed) {
    ctx.strokeStyle = "#cc4f00";
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    for (const m of state.members) {
      const n1 = state.result.deformed[m.n1];
      const n2 = state.result.deformed[m.n2];
      if (!n1 || !n2) continue;
      const a = toScreen(n1);
      const b = toScreen(n2);
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.setLineDash([]);
  }

  for (const n of state.nodes) {
    const p = toScreen(n);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fillStyle = isNodeSelected(n.id) ? "#f59f00" : n.locked ? "#e67700" : n.lockedX ? "#9775fa" : "#1154d6";
    ctx.fill();
    if (n.locked) {
      ctx.strokeStyle = "#e67700";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(p.x - 6, p.y - 6, 12, 12);
    }
    if (n.lockedX) {
      ctx.strokeStyle = "#9775fa";
      ctx.lineWidth = 1.5;
      ctx.setLineDash([3, 2]);
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 9);
      ctx.lineTo(p.x, p.y + 9);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    const load = loadByNode(n.id);
    if (load) {
      const vec = { x: load.fx / 90, y: -load.fy / 90 };
      drawArrow(p, vec, "#d12f2f");
    }

    const sup = supportByNode(n.id);
    if (sup) {
      drawSupport(n, sup.type);
    }
  }

  if (state.drag?.type === "memberPreview") {
    const a = toScreen(state.drag.startNode);
    const b = toScreen(state.drag.current);
    ctx.strokeStyle = "#1154d6";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    const memberDist = Math.hypot(state.drag.current.x - state.drag.startNode.x, state.drag.current.y - state.drag.startNode.y);
    if (memberDist > 1) {
      const text = formatLen(memberDist);
      ctx.font = "bold 11px Segoe UI";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const tw = ctx.measureText(text).width;
      const mx = (a.x + b.x) / 2;
      const my = (a.y + b.y) / 2;
      ctx.fillStyle = "rgba(255,255,255,0.88)";
      ctx.fillRect(mx - tw / 2 - 3, my - 8, tw + 6, 16);
      ctx.fillStyle = "#1154d6";
      ctx.fillText(text, mx, my);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }
  }

  if (state.drag?.type === "loadPreview") {
    const start = toScreen(state.drag.startNode);
    const curr = toScreen(state.drag.current);
    drawArrow(start, { x: curr.x - start.x, y: curr.y - start.y }, "#d12f2f");
  }

  if (state.drag?.type === "refLinePreview") {
    const a = toScreen(state.drag.startPt);
    const b = toScreen(state.drag.current);
    ctx.strokeStyle = "#22b8cf";
    ctx.lineWidth = 1.2;
    ctx.setLineDash([8, 5]);
    ctx.globalAlpha = 0.7;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.globalAlpha = 1;
  }

  if (state.drag?.type === "measurePreview") {
    const a = toScreen(state.drag.startPt);
    const b = toScreen(state.drag.current);
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const screenLen = Math.hypot(dx, dy);
    ctx.strokeStyle = "#d97706";
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
    ctx.setLineDash([]);
    if (screenLen > 10) {
      const worldDist = Math.hypot(state.drag.current.x - state.drag.startPt.x, state.drag.current.y - state.drag.startPt.y);
      ctx.font = "bold 11px Segoe UI";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      const text = formatLen(worldDist);
      const tw = ctx.measureText(text).width;
      ctx.fillStyle = "rgba(255,255,250,0.88)";
      ctx.fillRect((a.x + b.x) / 2 - tw / 2 - 3, (a.y + b.y) / 2 - 8, tw + 6, 16);
      ctx.fillStyle = "#92400e";
      ctx.fillText(text, (a.x + b.x) / 2, (a.y + b.y) / 2);
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }
  }

  if (state.drag?.type === "selectBox") {
    const x = Math.min(state.drag.sx, state.drag.cx);
    const y = Math.min(state.drag.sy, state.drag.cy);
    const w2 = Math.abs(state.drag.cx - state.drag.sx);
    const h2 = Math.abs(state.drag.cy - state.drag.sy);
    ctx.fillStyle = "rgba(17,84,214,0.12)";
    ctx.strokeStyle = "#1154d6";
    ctx.lineWidth = 1;
    ctx.setLineDash([6, 4]);
    ctx.fillRect(x, y, w2, h2);
    ctx.strokeRect(x, y, w2, h2);
    ctx.setLineDash([]);
  }

  drawRefs();
  drawMeasurements();
  drawHud();
}

function drawHud() {
  const dof = state.nodes.length * 2;
  const supCount = state.supports.length;
  const loadCount = state.loads.length;
  const r = state.result;
  const lines = [
    `Nodes: ${state.nodes.length}`,
    `Members: ${state.members.length}`,
    `Supports: ${supCount}`,
    `Nodal loads: ${loadCount}`,
    `Selected: ${state.selected.nodes.size}N / ${state.selected.members.size}M`,
    `E: ${Number(eInput.value).toFixed(0)} N/mm^2`,
    `A: ${Number(aInput.value).toFixed(0)} mm^2`,
    `DOF: ${dof}`,
  ];
  const cost = computeCost();
  lines.push(`Cost: $${cost.total.toFixed(2)} (joints $${cost.jointCost.toFixed(2)} + members $${cost.memberCost.toFixed(2)})`);
  if (r) {
    lines.push(`Status: solved`);
    lines.push(`Max |u|: ${r.maxDisp.toFixed(4)} mm`);
    lines.push(`Cond: ${r.note}`);
  }
  if (optimizer.running) {
    lines.push(`Optimize: running (${optimizer.iter} iters)`);
    lines.push(`Best cost: $${optimizer.bestScore.toFixed(2)}`);
  }
  if (maxMemberLengthLocked) {
    const maxLen = getConfiguredMaxMemberLength();
    lines.push(`Max length lock: ${maxLen != null ? formatLen(maxLen) : "invalid"}`);
  }
  hud.textContent = lines.join("\n");
}

function computeCost() {
  const jointCost = state.nodes.length * 3;
  let totalLengthM = 0;
  for (const m of state.members) {
    const n1 = nodeById(m.n1);
    const n2 = nodeById(m.n2);
    if (n1 && n2) totalLengthM += Math.hypot(n2.x - n1.x, n2.y - n1.y) / 1000;
  }
  const memberCost = totalLengthM * 12;
  return { jointCost, memberCost, total: jointCost + memberCost };
}

function formatN(v) {
  return (v / 1000).toFixed(2) + " kN";
}

function formatLen(mm) {
  return (mm / 1000).toFixed(2) + " m";
}

function solveSystem(nodes, members, supports, loads) {
  if (!nodes.length || !members.length) {
    return { ok: false, error: "Need at least one member and nodes." };
  }

  const nodeIndex = new Map();
  nodes.forEach((n, i) => nodeIndex.set(n.id, i));
  const ndof = nodes.length * 2;

  const K = Array.from({ length: ndof }, () => Array(ndof).fill(0));
  const F = Array(ndof).fill(0);

  for (const l of loads) {
    const i = nodeIndex.get(l.nodeId);
    if (i == null) continue;
    F[2 * i] += l.fx;
    F[2 * i + 1] += l.fy;
  }

  for (const m of members) {
    const n1 = nodes.find((n) => n.id === m.n1);
    const n2 = nodes.find((n) => n.id === m.n2);
    if (!n1 || !n2) continue;

    const dx = n2.x - n1.x;
    const dy = n2.y - n1.y;
    const L = Math.hypot(dx, dy);
    if (L < 1e-9) {
      return { ok: false, error: `Member ${m.id} has zero length.` };
    }

    const c = dx / L;
    const s = dy / L;
    const k = (m.E * m.A) / L;

    const ke = [
      [c * c, c * s, -c * c, -c * s],
      [c * s, s * s, -c * s, -s * s],
      [-c * c, -c * s, c * c, c * s],
      [-c * s, -s * s, c * s, s * s],
    ].map((row) => row.map((v) => v * k));

    const i = nodeIndex.get(m.n1);
    const j = nodeIndex.get(m.n2);
    const map = [2 * i, 2 * i + 1, 2 * j, 2 * j + 1];

    for (let r = 0; r < 4; r += 1) {
      for (let c2 = 0; c2 < 4; c2 += 1) {
        K[map[r]][map[c2]] += ke[r][c2];
      }
    }
  }

  const constrained = new Set();
  for (const s of supports) {
    const i = nodeIndex.get(s.nodeId);
    if (i == null) continue;
    if (s.type === "pin") {
      constrained.add(2 * i);
      constrained.add(2 * i + 1);
    } else if (s.type === "roller") {
      constrained.add(2 * i + 1);
    } else if (s.type === "rollerY") {
      constrained.add(2 * i);
    }
  }

  const free = [];
  for (let i = 0; i < ndof; i += 1) {
    if (!constrained.has(i)) free.push(i);
  }

  if (!constrained.size) {
    return { ok: false, error: "Model is unstable: no supports." };
  }

  const Kff = free.map((r) => free.map((c) => K[r][c]));
  const Ff = free.map((i) => F[i]);

  let Uf;
  try {
    Uf = gaussianSolve(Kff, Ff);
  } catch {
    return { ok: false, error: "Model is unstable or singular stiffness matrix." };
  }

  const U = Array(ndof).fill(0);
  free.forEach((d, i) => {
    U[d] = Uf[i];
  });

  const R = Array(ndof).fill(0);
  for (let i = 0; i < ndof; i += 1) {
    let v = 0;
    for (let j = 0; j < ndof; j += 1) {
      v += K[i][j] * U[j];
    }
    R[i] = v - F[i];
  }

  const memberForces = {};
  for (const m of members) {
    const n1 = nodes.find((n) => n.id === m.n1);
    const n2 = nodes.find((n) => n.id === m.n2);
    const i = nodeIndex.get(m.n1);
    const j = nodeIndex.get(m.n2);
    const dx = n2.x - n1.x;
    const dy = n2.y - n1.y;
    const L = Math.hypot(dx, dy);
    const c = dx / L;
    const s = dy / L;
    const ue = [U[2 * i], U[2 * i + 1], U[2 * j], U[2 * j + 1]];
    const axial = (m.E * m.A / L) * (-c * ue[0] - s * ue[1] + c * ue[2] + s * ue[3]);
    memberForces[m.id] = axial;
  }

  const jointLoads = {};
  for (const n of nodes) {
    jointLoads[n.id] = 0;
  }
  for (const m of members) {
    const f = Math.abs(memberForces[m.id] || 0);
    jointLoads[m.n1] = (jointLoads[m.n1] || 0) + f;
    jointLoads[m.n2] = (jointLoads[m.n2] || 0) + f;
  }

  const mag = U.reduce((acc, v) => Math.max(acc, Math.abs(v)), 0);
  const scale = mag < 1e-9 ? 1 : Math.min(200, 60 / mag);
  const deformed = {};
  for (const n of nodes) {
    const i = nodeIndex.get(n.id);
    deformed[n.id] = {
      x: n.x + U[2 * i] * scale,
      y: n.y + U[2 * i + 1] * scale,
    };
  }

  const reactions = {};
  for (const s of supports) {
    const i = nodeIndex.get(s.nodeId);
    reactions[s.nodeId] = {
      Rx: R[2 * i],
      Ry: R[2 * i + 1],
    };
  }

  return {
    ok: true,
    result: {
      U,
      R,
      reactions,
      memberForces,
      jointLoads,
      deformed,
      maxDisp: mag,
      note: free.length ? `${free.length} free DOF` : "fully constrained",
    },
  };
}

function solve() {
  const mergedNodes = mergeCoincidentNodes();
  if (violatesMaxMemberLength()) {
    const maxLen = getConfiguredMaxMemberLength();
    setStatus(`Solve blocked: model exceeds locked max member length (${maxLen != null ? formatLen(maxLen) : "invalid"}).`, "error");
    return;
  }
  const out = solveSystem(state.nodes, state.members, state.supports, state.loads);
  if (!out.ok) {
    setStatus(out.error, "error");
    return;
  }

  state.result = out.result;
  const reactionLines = Object.entries(out.result.reactions)
    .slice(0, 6)
    .map(([id, r]) => `Node ${id}: Rx ${formatN(r.Rx)}, Ry ${formatN(r.Ry)}`)
    .join("\n");
  const mergeNote = mergedNodes > 0 ? `\nMerged ${mergedNodes} coincident node(s) before solve.` : "";
  setStatus(`Solved.\n${reactionLines || "No reaction output."}${mergeNote}`, "ok");
}

function snapshotNodePositions() {
  const out = new Map();
  for (const n of state.nodes) {
    out.set(n.id, { x: n.x, y: n.y });
  }
  return out;
}

function applyNodePositions(snapshot) {
  for (const n of state.nodes) {
    const p = snapshot.get(n.id);
    if (p) {
      n.x = p.x;
      n.y = p.y;
    }
  }
}

function segmentsProperlyIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const cross = (ux, uy, vx, vy) => ux * vy - uy * vx;
  const abx = bx - ax, aby = by - ay;
  const cdx = dx - cx, cdy = dy - cy;
  const denom = cross(abx, aby, cdx, cdy);
  if (Math.abs(denom) < 1e-9) return false;
  const t = cross(cx - ax, cy - ay, cdx, cdy) / denom;
  const u = cross(cx - ax, cy - ay, abx, aby) / denom;
  return t > 1e-9 && t < 1 - 1e-9 && u > 1e-9 && u < 1 - 1e-9;
}

function movedNodeCausedCrossing(nodeId) {
  const ms = state.members;
  // Only check members attached to the moved node against all non-adjacent members
  for (let i = 0; i < ms.length; i++) {
    if (ms[i].n1 !== nodeId && ms[i].n2 !== nodeId) continue;
    const a = nodeById(ms[i].n1), b = nodeById(ms[i].n2);
    if (!a || !b) continue;
    for (let j = 0; j < ms.length; j++) {
      if (i === j) continue;
      if (ms[j].n1 === ms[i].n1 || ms[j].n1 === ms[i].n2 ||
          ms[j].n2 === ms[i].n1 || ms[j].n2 === ms[i].n2) continue;
      const c = nodeById(ms[j].n1), d = nodeById(ms[j].n2);
      if (!c || !d) continue;
      if (segmentsProperlyIntersect(a.x, a.y, b.x, b.y, c.x, c.y, d.x, d.y)) return true;
    }
  }
  return false;
}

function evaluateCurrentLayout(maxMemberLoad) {
  if (violatesMaxMemberLength()) {
    return null;
  }
  const out = solveSystem(state.nodes, state.members, state.supports, state.loads);
  if (!out.ok) return null;

  const memberValuesAbs = Object.values(out.result.memberForces).map((v) => Math.abs(v));
  const maxMember = Math.max(0, ...memberValuesAbs);

  // Constraint penalty: large cost added for each member exceeding load limit
  const denom = Math.max(1, maxMemberLoad);
  let penalty = 0;
  for (const m of memberValuesAbs) {
    const excess = Math.max(0, m - maxMemberLoad) / denom;
    penalty += excess * excess;
  }

  // Primary objective: minimize dollar cost
  const jointCost = state.nodes.length * 3;
  let totalLengthM = 0;
  for (const mem of state.members) {
    const n1 = nodeById(mem.n1);
    const n2 = nodeById(mem.n2);
    if (n1 && n2) totalLengthM += Math.hypot(n2.x - n1.x, n2.y - n1.y) / 1000;
  }
  const dollarCost = jointCost + totalLengthM * 12;

  const score = dollarCost + penalty * 1e6;

  return {
    score,
    maxMember,
    out,
  };
}

function finalizeOptimization(reason) {
  const out = solveSystem(state.nodes, state.members, state.supports, state.loads);
  if (out?.ok) {
    state.result = out.result;
    const maxMember = Math.max(0, ...Object.values(out.result.memberForces).map((v) => Math.abs(v)));
    const finalCost = computeCost();
    clog(`Done (${reason}) — ${optimizer.iter} iters, ${optimizer.accepted} accepted, cost $${finalCost.total.toFixed(2)}, max member ${formatN(maxMember)}`, "ok");
    setStatus(
      `Optimization ${reason}.\nIters: ${optimizer.iter}, accepted: ${optimizer.accepted}.\nFinal cost: $${finalCost.total.toFixed(2)}, max member: ${formatN(maxMember)}.`,
      "ok"
    );
  } else {
    clog(`Done (${reason}) but final solve failed: ${out?.error || "unknown error"}`, "error");
    setStatus(`Optimization ended but final solve failed: ${out?.error || "unknown error"}`, "error");
  }

  optimizer.running = false;
  if (optimizer.frameId != null) {
    cancelAnimationFrame(optimizer.frameId);
    optimizer.frameId = null;
  }
  const btn = document.getElementById("optimizeBtn");
  if (btn) btn.textContent = "Optimize";
  saveLocal();
  draw();
}

function optimizationStep(ts) {
  if (!optimizer.running) return;

  const elapsed = ts - optimizer.startMs;
  const progress = Math.min(1, elapsed / optimizer.durationMs);
  const temp = Math.max(0.01, 1 - progress);
  const tries = 30;

  for (let k = 0; k < tries; k += 1) {
    if (!optimizer.movableNodeIds.length) break;
    const nodeId = optimizer.movableNodeIds[Math.floor(Math.random() * optimizer.movableNodeIds.length)];
    const node = nodeById(nodeId);
    if (!node) continue;

    const oldX = node.x;
    const oldY = node.y;
    const step = 140 * temp + 6;
    if (!node.lockedX) node.x += (Math.random() * 2 - 1) * step;
    node.y += (Math.random() * 2 - 1) * step;

    if (movedNodeCausedCrossing(nodeId)) {
      node.x = oldX;
      node.y = oldY;
      continue;
    }

    const evalOut = evaluateCurrentLayout(optimizer.maxMemberLoad);
    if (!evalOut) {
      node.x = oldX;
      node.y = oldY;
      continue;
    }

    let accept = false;
    if (evalOut.score <= optimizer.currentScore) {
      accept = true;
    } else {
      const p = Math.exp((optimizer.currentScore - evalOut.score) / (0.25 * temp + 1e-6));
      accept = Math.random() < p;
    }

    if (accept) {
      optimizer.currentScore = evalOut.score;
      optimizer.currentAnalysis = evalOut.out.result;
      optimizer.accepted += 1;
      if (evalOut.score < optimizer.bestScore) {
        optimizer.bestScore = evalOut.score;
        optimizer.bestNodePos = snapshotNodePositions();
        optimizer.bestAnalysis = evalOut.out.result;
      }
    } else {
      node.x = oldX;
      node.y = oldY;
    }

    optimizer.iter += 1;
  }

  if (optimizer.currentAnalysis) {
    state.result = optimizer.currentAnalysis;
  }

  const maxMemberLive = optimizer.currentAnalysis
    ? Math.max(0, ...Object.values(optimizer.currentAnalysis.memberForces || {}).map((v) => Math.abs(v)))
    : 0;
  setStatus(
    `Optimizing live... ${Math.round(progress * 100)}%\nIters: ${optimizer.iter}, accepted: ${optimizer.accepted}\nBest cost: $${optimizer.bestScore.toFixed(2)}\nCurrent max member: ${formatN(maxMemberLive)}`,
    "ok"
  );
  draw();

  if (progress >= 1) {
    finalizeOptimization("completed");
    return;
  }

  optimizer.frameId = requestAnimationFrame(optimizationStep);
}

function toggleOptimize() {
  if (optimizer.running) {
    finalizeOptimization("stopped");
    return;
  }

  const durationSec = Number(optSecondsInput.value || 0);
  const maxMemberLoad = Number(optMaxMemberLoadInput.value || 0);
  clog(`Optimize pressed — duration=${durationSec}s, maxLoad=${maxMemberLoad}N`);
  if (!Number.isFinite(durationSec) || durationSec <= 0) {
    clog("Aborted: duration must be > 0", "error");
    setStatus("Optimizer: time must be > 0 seconds.", "error");
    return;
  }
  if (!Number.isFinite(maxMemberLoad) || maxMemberLoad <= 0) {
    clog("Aborted: max member load must be > 0", "error");
    setStatus("Optimizer: max member load must be > 0 N.", "error");
    return;
  }

  const supportNodes = new Set(state.supports.map((s) => s.nodeId));
  const movable = state.nodes.filter((n) => !n.locked && (!supportNodes.has(n.id) || n.lockedX)).map((n) => n.id);
  clog(`Nodes: ${state.nodes.length} total, ${movable.length} movable, ${state.supports.length} supports, ${state.loads.length} loads`);
  if (!movable.length) {
    clog("Aborted: no movable nodes", "error");
    setStatus("Optimizer: no movable nodes (supports are fixed).", "error");
    return;
  }
  if (!state.loads.length) {
    clog("Aborted: no loads", "error");
    setStatus("Optimizer: add at least one nodal load first.", "error");
    return;
  }
  if (violatesMaxMemberLength()) {
    const maxLen = getConfiguredMaxMemberLength();
    clog(`Aborted: member length violation (max=${formatLen(maxLen)})`, "error");
    setStatus(`Optimizer: current model violates max member length lock (${maxLen != null ? formatLen(maxLen) : "invalid"}).`, "error");
    return;
  }

  const initialEval = evaluateCurrentLayout(maxMemberLoad);
  if (!initialEval) {
    clog("Aborted: initial layout not solvable — check supports, members, and that no members cross", "error");
    setStatus("Optimizer: structure must be solvable before optimization.", "error");
    return;
  }
  clog(`Initial cost $${initialEval.score.toFixed(2)}, max member ${formatN(initialEval.maxMember)}`, "ok");

  pushHistory();
  optimizer.running = true;
  optimizer.frameId = null;
  optimizer.startMs = performance.now();
  optimizer.durationMs = durationSec * 1000;
  optimizer.movableNodeIds = movable;
  optimizer.maxMemberLoad = maxMemberLoad;
  optimizer.bestScore = initialEval.score;
  optimizer.currentScore = initialEval.score;
  optimizer.bestNodePos = snapshotNodePositions();
  optimizer.bestAnalysis = initialEval.out.result;
  optimizer.iter = 0;
  optimizer.accepted = 0;
  optimizer.currentAnalysis = initialEval.out.result;
  state.result = initialEval.out.result;

  const btn = document.getElementById("optimizeBtn");
  if (btn) btn.textContent = "Stop Optimize";
  clog(`Optimization started — ${movable.length} movable nodes`, "ok");
  setStatus(`Optimization started...`, "ok");
  draw();
  optimizer.frameId = requestAnimationFrame(optimizationStep);
}

function gaussianSolve(A, b) {
  const n = A.length;
  if (n === 0) return [];
  const M = A.map((row, i) => [...row, b[i]]);

  for (let k = 0; k < n; k += 1) {
    let pivot = k;
    for (let i = k + 1; i < n; i += 1) {
      if (Math.abs(M[i][k]) > Math.abs(M[pivot][k])) pivot = i;
    }
    if (Math.abs(M[pivot][k]) < 1e-12) {
      throw new Error("Singular");
    }
    [M[k], M[pivot]] = [M[pivot], M[k]];

    const div = M[k][k];
    for (let j = k; j <= n; j += 1) {
      M[k][j] /= div;
    }

    for (let i = 0; i < n; i += 1) {
      if (i === k) continue;
      const f = M[i][k];
      for (let j = k; j <= n; j += 1) {
        M[i][j] -= f * M[k][j];
      }
    }
  }

  return M.map((row) => row[n]);
}

function saveJson() {
  const data = JSON.stringify(cloneModel(), null, 2);
  const blob = new Blob([data], { type: "application/json" });
  downloadBlob(blob, "truss-project.json");
}

function openJsonFile(file) {
  const fr = new FileReader();
  fr.onload = () => {
    try {
      const parsed = JSON.parse(String(fr.result));
      pushHistory();
      applyModel(parsed);
      setStatus("JSON model loaded.", "ok");
      draw();
    } catch {
      setStatus("Invalid JSON file.", "error");
    }
  };
  fr.readAsText(file);
}

function exportDxf() {
  const lines = [];
  lines.push("0", "SECTION", "2", "ENTITIES");
  for (const m of state.members) {
    const n1 = nodeById(m.n1);
    const n2 = nodeById(m.n2);
    if (!n1 || !n2) continue;
    lines.push(
      "0", "LINE",
      "8", "0",
      "10", String(n1.x),
      "20", String(n1.y),
      "30", "0",
      "11", String(n2.x),
      "21", String(n2.y),
      "31", "0"
    );
  }
  lines.push("0", "ENDSEC", "0", "EOF");
  downloadBlob(new Blob([lines.join("\n")], { type: "application/dxf" }), "truss.dxf");
}

function exportSvg() {
  if (!state.nodes.length) { setStatus("Nothing to export.", "error"); return; }

  // Compute bounding box in world coords (mm)
  const xs = state.nodes.map((n) => n.x);
  const ys = state.nodes.map((n) => n.y);
  const minX = Math.min(...xs), maxX = Math.max(...xs);
  const minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = 40; // mm padding
  const W = (maxX - minX) + pad * 2;
  const H = (maxY - minY) + pad * 2;

  // SVG uses Y-down; world uses Y-up — flip vertically
  const tx = (x) => x - minX + pad;
  const ty = (y) => H - (y - minY + pad); // flip

  const maxLenSvg = maxMemberLengthLocked ? getConfiguredMaxMemberLength() : null;
  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${(W/1000).toFixed(4)}m" height="${(H/1000).toFixed(4)}m" viewBox="0 0 ${W.toFixed(2)} ${H.toFixed(2)}">`);
  parts.push(`  <!-- units: mm -->`);

  // Members
  for (const m of state.members) {
    const n1 = nodeById(m.n1);
    const n2 = nodeById(m.n2);
    if (!n1 || !n2) continue;
    const tooLong = maxLenSvg != null && memberLength(m) > maxLenSvg + 1e-6;
    const stroke = tooLong ? "#e03131" : "#222222";
    const sw = tooLong ? 3 : 2;
    parts.push(`  <line x1="${tx(n1.x).toFixed(2)}" y1="${ty(n1.y).toFixed(2)}" x2="${tx(n2.x).toFixed(2)}" y2="${ty(n2.y).toFixed(2)}" stroke="${stroke}" stroke-width="${sw}" />`);
  }

  // Nodes
  for (const n of state.nodes) {
    const fill = n.locked ? "#e67700" : n.lockedX ? "#9775fa" : "#1154d6";
    parts.push(`  <circle cx="${tx(n.x).toFixed(2)}" cy="${ty(n.y).toFixed(2)}" r="4" fill="${fill}" />`);
  }

  // Reference lines
  for (const r of state.refs) {
    parts.push(`  <line x1="${tx(r.x1).toFixed(2)}" y1="${ty(r.y1).toFixed(2)}" x2="${tx(r.x2).toFixed(2)}" y2="${ty(r.y2).toFixed(2)}" stroke="#22b8cf" stroke-width="1" stroke-dasharray="8 5" opacity="0.7" />`);
  }

  // Dimension annotations from measurements
  for (const meas of state.measurements) {
    const ax = tx(meas.x1), ay = ty(meas.y1), bx = tx(meas.x2), by = ty(meas.y2);
    const len = Math.hypot(meas.x2 - meas.x1, meas.y2 - meas.y1);
    const mx = (ax + bx) / 2, my = (ay + by) / 2;
    parts.push(`  <line x1="${ax.toFixed(2)}" y1="${ay.toFixed(2)}" x2="${bx.toFixed(2)}" y2="${by.toFixed(2)}" stroke="#f08c00" stroke-width="1" stroke-dasharray="4 2" />`);
    parts.push(`  <text x="${mx.toFixed(2)}" y="${(my - 6).toFixed(2)}" font-family="sans-serif" font-size="10" fill="#f08c00" text-anchor="middle">${formatLen(len)}</text>`);
  }

  parts.push(`</svg>`);
  downloadBlob(new Blob([parts.join("\n")], { type: "image/svg+xml" }), "truss.svg");
}

function importDxf(text) {
  const rows = text.split(/\r?\n/);
  const entities = [];

  for (let i = 0; i < rows.length - 1; i += 2) {
    const code = rows[i].trim();
    const val = rows[i + 1].trim();
    if (code === "0" && val === "LINE") {
      const e = { x1: 0, y1: 0, x2: 0, y2: 0 };
      i += 2;
      while (i < rows.length - 1) {
        const c = rows[i].trim();
        const v = rows[i + 1].trim();
        if (c === "0") {
          i -= 2;
          break;
        }
        if (c === "10") e.x1 = Number(v);
        else if (c === "20") e.y1 = Number(v);
        else if (c === "11") e.x2 = Number(v);
        else if (c === "21") e.y2 = Number(v);
        i += 2;
      }
      entities.push(e);
    }
  }

  if (!entities.length) {
    setStatus("No LINE entities found in DXF.", "error");
    return;
  }

  pushHistory();
  clearAllNoHistory();

  for (const e of entities) {
    const n1 = getOrCreateNode({ x: e.x1, y: e.y1 });
    const n2 = getOrCreateNode({ x: e.x2, y: e.y2 });
    addMember(n1.id, n2.id);
  }

  setStatus(`Imported ${entities.length} lines from DXF.`, "ok");
}

function clearAllNoHistory() {
  state.nodes = [];
  state.members = [];
  state.supports = [];
  state.loads = [];
  state.measurements = [];
  state.result = null;
  clearSelection();
  setLoadEditorFromSelection();
}

function selectByBox(sx0, sy0, sx1, sy1) {
  const xMin = Math.min(sx0, sx1);
  const xMax = Math.max(sx0, sx1);
  const yMin = Math.min(sy0, sy1);
  const yMax = Math.max(sy0, sy1);

  clearSelection();
  for (const n of state.nodes) {
    const p = toScreen(n);
    if (p.x >= xMin && p.x <= xMax && p.y >= yMin && p.y <= yMax) {
      state.selected.nodes.add(n.id);
    }
  }

  for (const m of state.members) {
    if (state.selected.nodes.has(m.n1) && state.selected.nodes.has(m.n2)) {
      state.selected.members.add(m.id);
    }
  }
}

function downloadBlob(blob, fileName) {
  const a = document.createElement("a");
  const url = URL.createObjectURL(blob);
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function zoomToFit() {
  if (!state.nodes.length) return;
  const xs = state.nodes.map((n) => n.x);
  const ys = state.nodes.map((n) => n.y);
  const minX = Math.min(...xs);
  const maxX = Math.max(...xs);
  const minY = Math.min(...ys);
  const maxY = Math.max(...ys);

  const ww = Math.max(1, maxX - minX);
  const hh = Math.max(1, maxY - minY);

  const vw = canvas.clientWidth - 100;
  const vh = canvas.clientHeight - 100;

  state.view.scale = Math.max(0.05, Math.min(vw / ww, vh / hh));
  state.view.ox = canvas.clientWidth / 2 - ((minX + maxX) / 2) * state.view.scale;
  state.view.oy = canvas.clientHeight / 2 + ((minY + maxY) / 2) * state.view.scale;
}

function handlePointerDown(ev) {
  const rect = canvas.getBoundingClientRect();
  const sx = ev.clientX - rect.left;
  const sy = ev.clientY - rect.top;
  const world = maybeSnap(toWorld(sx, sy));

  if (state.tool === "hand") {
    state.drag = { type: "pan", sx, sy, ox: state.view.ox, oy: state.view.oy };
    return;
  }

  if (state.tool === "select") {
    const hitNode = nearestNode(world, 14);
    if (hitNode) {
      if (!isNodeSelected(hitNode.id)) {
        selectSingleNode(hitNode.id);
        setLoadEditorFromSelection();
      }
      // Save pre-drag model so undo works correctly
      const predragModel = cloneModel();
      const positions = new Map();
      for (const id of state.selected.nodes) {
        const n = nodeById(id);
        if (n) positions.set(id, { x: n.x, y: n.y });
      }
      state.drag = { type: "nodeDrag", startSx: sx, startSy: sy, startPositions: positions, predragModel, moved: false };
      draw();
      return;
    }
    // fall through to selectBox
  }

  if (state.tool === "member") {
    const n = getOrCreateNode(world);
    state.drag = {
      type: "memberPreview",
      startNode: { ...n },
      startNodeId: n.id,
      current: { x: n.x, y: n.y },
    };
    return;
  }

  if (state.tool === "support") {
    const n = nearestNode(world, 14);
    if (!n) return;
    pushHistory();
    const found = supportByNode(n.id);
    if (found) {
      found.type = state.supportType;
    } else {
      state.supports.push({ nodeId: n.id, type: state.supportType });
    }
    state.result = null;
    saveLocal();
    draw();
    return;
  }

  if (state.tool === "load") {
    const n = nearestNode(world, 14);
    if (!n) return;
    selectSingleNode(n.id);
    setLoadEditorFromSelection();
    state.drag = { type: "loadPreview", startNode: { ...n }, startNodeId: n.id, current: world };
    return;
  }

  if (state.tool === "measure") {
    const n = nearestNode(world, 14);
    const startPt = n ? { x: n.x, y: n.y } : { ...world };
    state.drag = { type: "measurePreview", startPt, current: { ...startPt } };
    draw();
    return;
  }

  if (state.tool === "refLine") {
    const n = nearestNode(world, 14);
    const startPt = n ? { x: n.x, y: n.y } : { ...world };
    state.drag = { type: "refLinePreview", startPt, current: { ...startPt } };
    draw();
    return;
  }

  if (state.tool === "eraser") {
    const sp = { x: sx, y: sy };
    // Erase ref line if click is near its midpoint
    for (let i = state.refs.length - 1; i >= 0; i--) {
      const r = state.refs[i];
      const sa = toScreen({ x: r.x1, y: r.y1 });
      const sb = toScreen({ x: r.x2, y: r.y2 });
      const smx = (sa.x + sb.x) / 2;
      const smy = (sa.y + sb.y) / 2;
      if ((sp.x - smx) ** 2 + (sp.y - smy) ** 2 <= 18 ** 2) {
        pushHistory();
        state.refs.splice(i, 1);
        saveLocal();
        draw();
        return;
      }
    }
    // Erase measurement if click is near its midpoint
    for (let i = state.measurements.length - 1; i >= 0; i--) {
      const meas = state.measurements[i];
      const sa = toScreen({ x: meas.x1, y: meas.y1 });
      const sb = toScreen({ x: meas.x2, y: meas.y2 });
      const smx = (sa.x + sb.x) / 2;
      const smy = (sa.y + sb.y) / 2;
      if ((sp.x - smx) ** 2 + (sp.y - smy) ** 2 <= 18 ** 2) {
        pushHistory();
        state.measurements.splice(i, 1);
        saveLocal();
        draw();
        return;
      }
    }
    const targetLoad = nearestLoad(world, 14);
    if (targetLoad) {
      pushHistory();
      removeLoad(targetLoad.nodeId);
      state.result = null;
      saveLocal();
      draw();
      return;
    }

    const n = nearestNode(world, 14);
    if (n) {
      pushHistory();
      selectSingleNode(n.id);
      deleteSelected();
    } else {
      const m = nearestMember(world, 12);
      if (m) {
        pushHistory();
        selectSingleMember(m.id);
        deleteSelected();
      }
    }
    saveLocal();
    draw();
    return;
  }

  state.drag = { type: "selectBox", sx, sy, cx: sx, cy: sy };
  draw();
}

function handlePointerMove(ev) {
  const rect = canvas.getBoundingClientRect();
  const sx = ev.clientX - rect.left;
  const sy = ev.clientY - rect.top;
  const world = maybeSnap(toWorld(sx, sy));
  state.hover = world;

  if (!state.drag) {
    draw();
    return;
  }

  if (state.drag.type === "pan") {
    state.view.ox = state.drag.ox + (sx - state.drag.sx);
    state.view.oy = state.drag.oy + (sy - state.drag.sy);
  } else if (state.drag.type === "memberPreview") {
    state.drag.current = clampMemberEndpoint(state.drag.startNode, world);
  } else if (state.drag.type === "measurePreview" || state.drag.type === "refLinePreview") {
    state.drag.current = world;
  } else if (state.drag.type === "loadPreview") {
    state.drag.current = world;
  } else if (state.drag.type === "selectBox") {
    state.drag.cx = sx;
    state.drag.cy = sy;
  } else if (state.drag.type === "nodeDrag") {
    const worldDx = (sx - state.drag.startSx) / state.view.scale;
    const worldDy = -(sy - state.drag.startSy) / state.view.scale;
    for (const [nodeId, orig] of state.drag.startPositions) {
      const n = nodeById(nodeId);
      if (!n) continue;
      let nx = orig.x + worldDx;
      let ny = orig.y + worldDy;
      if (state.snapGrid) {
        nx = Math.round(nx / GRID) * GRID;
        ny = Math.round(ny / GRID) * GRID;
      }
      n.x = nx;
      n.y = ny;
    }
    state.drag.moved = true;
    state.result = null;
  }
  draw();
}

function handlePointerUp(ev) {
  if (!state.drag) return;

  const rect = canvas.getBoundingClientRect();
  const sx = ev.clientX - rect.left;
  const sy = ev.clientY - rect.top;
  const world = maybeSnap(toWorld(sx, sy));

  if (state.drag.type === "nodeDrag") {
    if (state.drag.moved) {
      state.history.push(state.drag.predragModel);
      if (state.history.length > 80) state.history.shift();
      state.future = [];
      state.result = null;
      saveLocal();
    }
    state.drag = null;
    draw();
    return;
  }

  if (state.drag.type === "measurePreview") {
    const n = nearestNode(world, 14);
    const endPt = n ? { x: n.x, y: n.y } : { ...world };
    const dist = Math.hypot(endPt.x - state.drag.startPt.x, endPt.y - state.drag.startPt.y);
    if (dist > 1) {
      pushHistory();
      state.measurements.push({ id: uidMeasure(), x1: state.drag.startPt.x, y1: state.drag.startPt.y, x2: endPt.x, y2: endPt.y });
      saveLocal();
    }
    state.drag = null;
    draw();
    return;
  }

  if (state.drag.type === "refLinePreview") {
    const n = nearestNode(world, 14);
    const endPt = n ? { x: n.x, y: n.y } : { ...world };
    const dist = Math.hypot(endPt.x - state.drag.startPt.x, endPt.y - state.drag.startPt.y);
    if (dist > 1) {
      pushHistory();
      state.refs.push({ id: uidRef(), x1: state.drag.startPt.x, y1: state.drag.startPt.y, x2: endPt.x, y2: endPt.y });
      saveLocal();
    }
    state.drag = null;
    draw();
    return;
  }

  if (state.drag.type === "memberPreview") {
    const startId = state.drag.startNodeId;
    pushHistory();
    const clamped = clampMemberEndpoint(state.drag.startNode, world);
    const end = getOrCreateNode(clamped);
    addMember(startId, end.id);
    state.result = null;
    saveLocal();
  }

  if (state.drag.type === "loadPreview") {
    const start = state.drag.startNode;
    const fx = (world.x - start.x) * 30;
    const fy = (world.y - start.y) * 30;
    pushHistory();
    const existing = loadByNode(state.drag.startNodeId);
    if (existing) {
      existing.fx = fx;
      existing.fy = fy;
    } else {
      state.loads.push({ nodeId: state.drag.startNodeId, fx, fy });
    }
    state.result = null;
    saveLocal();
  }

  if (state.drag.type === "selectBox") {
    const dx = sx - state.drag.sx;
    const dy = sy - state.drag.sy;
    const moved = Math.hypot(dx, dy);
    if (moved < 4) {
      const n = nearestNode(world, 14);
      if (n) {
        selectSingleNode(n.id);
        setLoadEditorFromSelection();
      } else {
        const m = nearestMember(world, 12);
        if (m) {
          selectSingleMember(m.id);
        } else {
          clearSelection();
        }
        setLoadEditorFromSelection();
      }
    } else {
      selectByBox(state.drag.sx, state.drag.sy, sx, sy);
      setLoadEditorFromSelection();
    }
  }

  state.drag = null;
  draw();
}

function bindUI() {
  document.querySelectorAll(".tool").forEach((b) => {
    b.addEventListener("click", () => {
      state.tool = b.dataset.tool;
      document.querySelectorAll(".tool").forEach((x) => x.classList.toggle("active", x === b));
    });
  });

  supportTypeInput.addEventListener("change", () => {
    state.supportType = supportTypeInput.value;
  });

  eInput.addEventListener("change", () => {
    state.defaultE = Number(eInput.value || 210000);
  });

  aInput.addEventListener("change", () => {
    state.defaultA = Number(aInput.value || 1000);
  });

  function applyTypedLoad() {
    const nodeId = getSingleSelectedNodeId();
    if (nodeId == null) {
      setStatus("Select exactly one node to type a load value.", "error");
      return;
    }
    const fx = Number(loadFxInput.value || 0);
    const fy = Number(loadFyInput.value || 0);
    if (Number.isNaN(fx) || Number.isNaN(fy)) {
      setStatus("Invalid load value.", "error");
      return;
    }
    pushHistory();
    upsertLoad(nodeId, fx, fy);
    state.result = null;
    saveLocal();
    draw();
    setStatus(`Load updated on node ${nodeId}.`, "ok");
  }

  function clearTypedLoad() {
    const nodeId = getSingleSelectedNodeId();
    if (nodeId == null) {
      setStatus("Select exactly one node to delete a load.", "error");
      return;
    }
    pushHistory();
    const removed = removeLoad(nodeId);
    state.result = null;
    setLoadEditorFromSelection();
    saveLocal();
    draw();
    setStatus(removed ? `Load removed from node ${nodeId}.` : `No load on node ${nodeId}.`, removed ? "ok" : "");
  }

  document.getElementById("applyLoadBtn").addEventListener("click", applyTypedLoad);
  document.getElementById("clearLoadBtn").addEventListener("click", clearTypedLoad);
  loadFxInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") applyTypedLoad();
  });
  loadFyInput.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") applyTypedLoad();
  });

  showForcesInput.addEventListener("change", () => {
    state.showForces = showForcesInput.checked;
    draw();
  });

  showDefInput.addEventListener("change", () => {
    state.showDeformed = showDefInput.checked;
    draw();
  });

  snapGridInput.addEventListener("change", () => {
    state.snapGrid = snapGridInput.checked;
  });

  document.getElementById("gridSize").addEventListener("change", (ev) => {
    const v = Number(ev.target.value);
    if (Number.isFinite(v) && v > 0) GRID = v * 1000;
  });

  document.getElementById("solveBtn").addEventListener("click", () => {
    solve();
    draw();
  });

  document.getElementById("zoomFitBtn").addEventListener("click", () => {
    zoomToFit();
    draw();
  });

  document.getElementById("undoBtn").addEventListener("click", () => {
    undo();
    draw();
  });

  document.getElementById("redoBtn").addEventListener("click", () => {
    redo();
    draw();
  });

  document.getElementById("deleteBtn").addEventListener("click", () => {
    deleteSelected();
    draw();
    saveLocal();
  });

  document.getElementById("lockNodeBtn").addEventListener("click", () => {
    if (!state.selected.nodes.size) {
      setStatus("Select a node first to lock/unlock it.", "error");
      return;
    }
    pushHistory();
    for (const id of state.selected.nodes) {
      const n = nodeById(id);
      if (n) { n.locked = !n.locked; if (n.locked) n.lockedX = false; }
    }
    draw();
    saveLocal();
  });

  document.getElementById("lockXBtn").addEventListener("click", () => {
    if (!state.selected.nodes.size) {
      setStatus("Select a node first to lock its X position.", "error");
      return;
    }
    pushHistory();
    for (const id of state.selected.nodes) {
      const n = nodeById(id);
      if (n) { n.lockedX = !n.lockedX; if (n.lockedX) n.locked = false; }
    }
    draw();
    saveLocal();
  });

  document.getElementById("clearBtn").addEventListener("click", () => {
    clearAll();
    draw();
    saveLocal();
  });

  document.getElementById("mirrorRightBtn").addEventListener("click", () => {
    mirror("right");
    draw();
    saveLocal();
  });

  document.getElementById("mirrorTopBtn").addEventListener("click", () => {
    mirror("top");
    draw();
    saveLocal();
  });

  document.getElementById("flipLoadsBtn").addEventListener("click", () => {
    flipLoads();
    draw();
    saveLocal();
  });

  document.getElementById("triangulateBtn").addEventListener("click", () => {
    triangulate();
    draw();
    saveLocal();
  });

  document.getElementById("optimizeBtn").addEventListener("click", toggleOptimize);

  function refreshMaxLenButton() {
    toggleMaxMemberLengthBtn.classList.toggle("active", maxMemberLengthLocked);
    toggleMaxMemberLengthBtn.textContent = maxMemberLengthLocked ? "Unlock Max Member Length" : "Lock Max Member Length";
  }

  toggleMaxMemberLengthBtn.addEventListener("click", () => {
    if (!maxMemberLengthLocked) {
      const maxLen = getConfiguredMaxMemberLength();
      if (maxLen == null) {
        setStatus("Max member length must be > 0.", "error");
        return;
      }
      maxMemberLengthLocked = true;
      if (violatesMaxMemberLength()) {
        setStatus(`Warning: existing members exceed ${formatLen(maxLen)}. Editing/optimization now enforces this lock.`, "error");
      } else {
        setStatus(`Max member length locked at ${formatLen(maxLen)}.`, "ok");
      }
    } else {
      maxMemberLengthLocked = false;
      setStatus("Max member length lock disabled.", "ok");
    }
    refreshMaxLenButton();
    draw();
  });

  maxMemberLengthInput.addEventListener("change", () => {
    if (!maxMemberLengthLocked) return;
    const maxLen = getConfiguredMaxMemberLength();
    if (maxLen == null) {
      setStatus("Max member length must be > 0.", "error");
      return;
    }
    if (violatesMaxMemberLength()) {
      setStatus(`Current model exceeds updated max length ${formatLen(maxLen)}.`, "error");
    } else {
      setStatus(`Max member length updated to ${formatLen(maxLen)}.`, "ok");
    }
    draw();
  });
  refreshMaxLenButton();

  document.getElementById("saveJsonBtn").addEventListener("click", saveJson);

  const jsonInput = document.getElementById("openJsonInput");
  document.getElementById("openJsonBtn").addEventListener("click", () => jsonInput.click());
  jsonInput.addEventListener("change", () => {
    const file = jsonInput.files?.[0];
    if (file) openJsonFile(file);
    jsonInput.value = "";
  });

  document.getElementById("exportDxfBtn").addEventListener("click", exportDxf);
  document.getElementById("exportSvgBtn").addEventListener("click", exportSvg);

  const dxfInput = document.getElementById("importDxfInput");
  document.getElementById("importDxfBtn").addEventListener("click", () => dxfInput.click());
  dxfInput.addEventListener("change", () => {
    const file = dxfInput.files?.[0];
    if (!file) return;
    const fr = new FileReader();
    fr.onload = () => {
      importDxf(String(fr.result));
      draw();
      saveLocal();
    };
    fr.readAsText(file);
    dxfInput.value = "";
  });

  canvas.addEventListener("pointerdown", handlePointerDown);
  canvas.addEventListener("pointermove", handlePointerMove);
  canvas.addEventListener("pointerup", handlePointerUp);
  canvas.addEventListener("pointerleave", () => {
    if (state.drag?.type !== "pan") state.drag = null;
  });

  canvas.addEventListener("wheel", (ev) => {
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;
    const before = toWorld(sx, sy);
    const factor = ev.deltaY < 0 ? 1.1 : 0.9;
    state.view.scale = Math.max(0.001, Math.min(5000, state.view.scale * factor));
    const after = toScreen(before);
    state.view.ox += sx - after.x;
    state.view.oy += sy - after.y;
    draw();
  }, { passive: false });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "Delete") {
      deleteSelected();
      draw();
      saveLocal();
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
      ev.preventDefault();
      if (ev.shiftKey) redo(); else undo();
      draw();
    }
  });
}

function boot() {
  bindUI();
  loadLocal();
  resize();
  setLoadEditorFromSelection();
  draw();
  setStatus(
    "Local truss editor ready.\nTools: draw members, add supports, apply loads, solve.",
    "ok"
  );
  window.addEventListener("resize", resize);

  setInterval(() => {
    saveLocal();
  }, 4000);
}

boot();
