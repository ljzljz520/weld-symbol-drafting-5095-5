import { renderScene, buildBlockFromEdge } from './src/renderer.mjs';
import {
  VIEWS,
  buildPages,
  deriveOrientationIndependently,
  verifyAttachment,
  viewMatrix
} from './src/projection.mjs';
import { traceBlockToJoint, getEdge } from './src/model.mjs';
import { invert, applyMatrix } from './src/geometry.mjs';
import { SYMBOL_SET } from './src/symbols.mjs';

const SAMPLE_URL = './data/sample-part.json';

const state = {
  model: null,
  view: 'front',
  strategy: 'semantic',
  showEdgeLabels: true,
  showBadges: true,
  selectedBlockId: null,
  highlightEdgeIds: [],
  pendingSymbol: 'fillet',
  userBlocks: []
};

const $ = (id) => document.getElementById(id);

async function loadSample() {
  const res = await fetch(SAMPLE_URL);
  if (!res.ok) throw new Error(`素材载入失败: ${res.status}`);
  state.model = await res.json();
  state.userBlocks = [];
  state.selectedBlockId = null;
  $('sampleTitle').textContent = state.model.title;
  $('sampleDesc').textContent = state.model.description;
  setStatus(`已载入素材 <strong>${state.model.id}</strong>：${state.model.blocks.length} 个按图块存储的符号/附注，${state.model.edges.length} 条连接边。`);
  renderAll();
}

function liveModel() {
  return state.userBlocks.length
    ? { ...state.model, blocks: [...state.model.blocks, ...state.userBlocks] }
    : state.model;
}

function renderAll() {
  if (!state.model) return;
  const model = liveModel();
  $('viewport').innerHTML = renderScene({
    model,
    viewId: state.view,
    strategy: state.strategy,
    showEdgeLabels: state.showEdgeLabels,
    showBadges: state.showBadges,
    highlightEdgeIds: state.highlightEdgeIds,
    selectedBlockId: state.selectedBlockId
  });
  bindEdgePicking();
  renderPages(model);
  renderTraceTable(model);
  syncButtons();
}

function bindEdgePicking() {
  const svg = $('viewport').querySelector('svg.scene');
  if (!svg) return;
  svg.querySelectorAll('[data-edge-id]').forEach((node) => {
    node.addEventListener('click', (event) => {
      const edgeId = node.getAttribute('data-edge-id');
      placeOnEdge(edgeId, event, svg);
    });
  });
}

function toModelPoint(event, svg) {
  const pt = svg.createSVGPoint();
  pt.x = event.clientX;
  pt.y = event.clientY;
  const ctm = svg.getScreenCTM();
  const viewPt = pt.matrixTransform(ctm.inverse());
  return applyMatrix(invert(viewMatrix(state.view)), [viewPt.x, viewPt.y]);
}

function placeOnEdge(edgeId, event, svg) {
  const model = state.model;
  const edge = getEdge(model, edgeId);
  const modelPoint = event ? toModelPoint(event, svg) : null;
  const block = buildBlockFromEdge(model, edgeId, state.pendingSymbol, modelPoint, (p) => p);
  block.id = `U${state.userBlocks.length + 1}`;
  block.anchor = modelPoint ?? block.anchor;
  state.userBlocks.push(block);
  state.highlightEdgeIds = [edgeId];
  state.selectedBlockId = block.id;
  setStatus(
    `第一步：选中连接边 <strong>${edgeId}</strong>（接头 ${edge.joint}，${edge.face} 侧）并放置 ${block.symbol}。` +
      `随后符号朝向由源侧别推导 —— 箭头侧 <strong>${block.arrowSide}</strong>，箭头实指仍落在该边上。`
  );
  renderAll();
  showConsequence(block);
}

function showConsequence(block) {
  const model = liveModel();
  const rows = [];
  for (const viewId of Object.keys(VIEWS)) {
    const v = verifyAttachment(model, block, viewId);
    rows.push(`${VIEWS[viewId].name.padEnd(14)} 附着=${v.passed ? '通过' : '失败'} 边=${v.candidateEdgeIds.join('/') || '-'} 箭头侧=${v.arrowSide}`);
  }
  $('reviewOutput').textContent =
    `本次输入的后果（图块 ${block.id}，源边 ${block.edge}）：\n` + rows.join('\n');
}

function renderPages(model) {
  const pages = buildPages(model);
  $('pages').innerHTML = pages
    .map((page) => {
      const svg = renderScene({
        model,
        viewId: page.view,
        strategy: state.strategy,
        showEdgeLabels: true,
        showBadges: state.showBadges
      });
      const tag = page.flip.mustFlip
        ? '<span class="flip-tag flip">需要翻面</span>'
        : '<span class="flip-tag keep">保持不翻</span>';
      return `<article class="page-card">
        <h3>${page.title}${tag}</h3>
        <div class="viewport">${svg}</div>
        <p>${page.flip.reason}</p>
      </article>`;
    })
    .join('');
}

function renderTraceTable(model) {
  $('traceTable').innerHTML = model.blocks
    .map((b) => {
      const trace = traceBlockToJoint(model, b);
      const side = b.orientationResolved
        ? `<span class="pill ok">箭头侧 ${b.arrowSide}</span>`
        : '<span class="pill pending">未决 ◇</span>';
      return `<tr>
        <td>${b.id}</td><td>${b.symbol}</td><td>${trace.jointId}</td>
        <td>${trace.sourceEdgeId ?? '—'}</td><td>${side}</td><td>${b.note}</td>
      </tr>`;
    })
    .join('');
}

function runReview() {
  const model = liveModel();
  const lines = ['复查：独立推导符号朝向，再与焊缝图形符号运行值比较', '='.repeat(52)];
  for (const viewId of ['front', 'back', 'mirroredRotated']) {
    lines.push(`\n【${VIEWS[viewId].name}】`);
    for (const block of model.blocks) {
      const d = deriveOrientationIndependently(model, block, viewId);
      const attach = verifyAttachment(model, block, viewId);
      lines.push(
        `${block.id} ${block.symbol.padEnd(9)} 预期=${d.expectedArrowSide.padEnd(10)} 运行=${block.arrowSide.padEnd(10)} ` +
          `附着=${attach.passed ? '通过' : '失败'}${d.derivable ? ` 一致=${d.matchesStored}` : `（${d.reason}）`}`
      );
    }
  }
  $('reviewOutput').textContent = lines.join('\n');
  setStatus('复查完成：独立推导值与运行值已并列输出；未决符号仍保留 ◇，等待作者补证。');
}

function setStatus(html) {
  $('status').innerHTML = html;
}

function syncButtons() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-view') === state.view);
  });
  document.querySelectorAll('[data-strategy]').forEach((btn) => {
    btn.classList.toggle('active', btn.getAttribute('data-strategy') === state.strategy);
  });
}

function bindControls() {
  document.querySelectorAll('[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.view = btn.getAttribute('data-view');
      setStatus(`观察位置切换到 <strong>${VIEWS[state.view].name}</strong>，符号朝向叠加在成图上供核对。`);
      renderAll();
    });
  });
  document.querySelectorAll('[data-strategy]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.strategy = btn.getAttribute('data-strategy');
      const note =
        state.strategy === 'naive'
          ? '朴素镜像：图块整体变换，文字被翻反，用于对照分别运输的必要性。'
          : state.strategy === 'preserve'
            ? '保留源侧别到投影视图再定方向。'
            : '分别运输几何路径与注释语义，箭头侧语义随图块保留。';
      setStatus(note);
      renderAll();
    });
  });
  $('toggleEdges').addEventListener('change', (e) => {
    state.showEdgeLabels = e.target.checked;
    setStatus(state.showEdgeLabels ? '已加回边号，输出两页详图。' : '拿去方向标记/边号：未决符号 ◇ 仍保留供作者补证。');
    renderAll();
  });
  $('toggleBadges').addEventListener('change', (e) => {
    state.showBadges = e.target.checked;
    renderAll();
  });
  $('symbolSelect').addEventListener('change', (e) => {
    state.pendingSymbol = e.target.value;
  });
  $('reviewBtn').addEventListener('click', runReview);
  $('reloadBtn').addEventListener('click', loadSample);
}

function populateSymbolSelect() {
  $('symbolSelect').innerHTML = SYMBOL_SET.map(
    (s) => `<option value="${s.id}">${s.name}（${s.id}）</option>`
  ).join('');
}

bindControls();
populateSymbolSelect();
loadSample().catch((err) => setStatus(`<strong style="color:var(--warn)">${err.message}</strong>`));
