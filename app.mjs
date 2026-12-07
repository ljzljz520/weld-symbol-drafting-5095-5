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
import {
  convertLegacyAtlas,
  mergeMigratedBlocks,
  sealInversion,
  recomputeSlotWall,
  deliveryViewFor,
  verifyComplementSection,
  LANE,
  TRANSFORM_KIND
} from './src/migration.mjs';

const SAMPLE_URL = './data/sample-part.json';
const LEGACY_URL = './data/legacy-mirror-atlas.json';

const state = {
  model: null,
  view: 'front',
  strategy: 'semantic',
  showEdgeLabels: true,
  showBadges: true,
  selectedBlockId: null,
  highlightEdgeIds: [],
  pendingSymbol: 'fillet',
  userBlocks: [],
  migration: null,
  migratedModel: null,
  deliveryMode: false
};

const $ = (id) => document.getElementById(id);

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

async function loadSample() {
  const res = await fetch(SAMPLE_URL);
  if (!res.ok) throw new Error(`素材载入失败: ${res.status}`);
  state.model = await res.json();
  state.userBlocks = [];
  state.selectedBlockId = null;
  state.migration = null;
  state.migratedModel = null;
  state.deliveryMode = false;
  $('migrationSummary').textContent = '尚未迁移。';
  $('migrationTable').innerHTML = '';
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

function activeModel() {
  if (state.migratedModel) return state.migratedModel;
  return liveModel();
}

function renderAll() {
  if (!state.model) return;
  const model = activeModel();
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
  bindNotePopovers(model);
  renderPages(model);
  renderTraceTable(model);
  if (state.migration) renderMigrationTable();
  syncButtons();
}

function bindNotePopovers(model) {
  document.querySelectorAll('[data-note-for]').forEach((node) => {
    node.addEventListener('click', () => {
      const blockId = node.getAttribute('data-note-for');
      const block = model.blocks.find((b) => b.id === blockId);
      if (!block) return;
      showNotePopover(node, block);
    });
  });
}

function showNotePopover(anchor, block) {
  const pop = $('notePopover');
  const mig = block.migration;
  const rows = [
    [`图块`, block.id],
    [`符号`, block.symbol],
    [`历史注记（用件说明）`, block.note ?? '—'],
    [`原接头`, block.joint ?? '—'],
    [`源连接边（槽壁）`, block.edge ?? '—'],
    [`箭头侧`, block.orientationResolved ? block.arrowSide : '未决 ◇']
  ];
  if (mig) {
    rows.push([`迁移车道`, mig.lane]);
    if (mig.assemblyNo) rows.push([`原装配侧编号`, mig.assemblyNo]);
    if (mig.mirrorPick) rows.push([`镜中取件方向`, mig.mirrorPick.label]);
    if (mig.slotWall) rows.push([`复算槽壁`, mig.slotWall]);
    if (mig.holdReason) rows.push([`挂起原因`, mig.holdReason]);
    if (mig.sealed) rows.push([`封存时段`, mig.sealedAt]);
  }
  pop.innerHTML = rows.map(([k, v]) => `<div><b>${escapeHtml(k)}</b><span>${escapeHtml(v)}</span></div>`).join('');
  const rect = anchor.getBoundingClientRect();
  pop.style.left = `${rect.left + window.scrollX}px`;
  pop.style.top = `${rect.bottom + window.scrollY + 6}px`;
  pop.hidden = false;
  clearTimeout(showNotePopover._t);
  showNotePopover._t = setTimeout(() => {
    pop.hidden = true;
  }, 6000);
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
  const model = activeModel();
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
        <td>${b.id}</td><td>${b.symbol}</td><td>${trace?.jointId ?? '—'}</td>
        <td>${trace?.sourceEdgeId ?? '—'}</td><td>${side}</td>
        <td><a class="note-link" data-note-for="${b.id}" href="javascript:void(0)">${escapeHtml(b.note)}</a></td>
      </tr>`;
    })
    .join('');
  bindNotePopovers(model);
}

function runReview() {
  const model = activeModel();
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

function laneLabel(lane, sealed) {
  if (lane === LANE.SEAL || sealed) return '<span class="pill seal">seal 已封存</span>';
  if (lane === LANE.HOLD) return '<span class="pill pending">hold 挂起</span>';
  return '<span class="pill ok">auto 自动</span>';
}

async function runMigration() {
  const res = await fetch(LEGACY_URL);
  if (!res.ok) throw new Error(`旧版图册载入失败: ${res.status}`);
  const legacy = await res.json();
  const conversion = convertLegacyAtlas(state.model, legacy);
  state.migration = conversion;
  state.migratedModel = mergeMigratedBlocks(state.model, conversion);
  state.deliveryMode = false;
  const autoCount = conversion.blocks.length;
  const holdCount = conversion.holds.length;
  $('migrationSummary').innerHTML =
    `转换完成：<strong>${autoCount}</strong> 条凭槽壁复算自动迁移，<strong>${holdCount}</strong> 条方位不足挂起待手标；` +
    `观察侧倒置记录须在表内逐条封存（仅一个时段）。`;
  setStatus(
    `旧版转换器已输出可回读成件 <strong>${conversion.artifact.artifactId}</strong>：页边观察方向未参与判定，` +
      '全部结论来自「用件页指向的槽壁」复算与互补剖面。'
  );
  renderAll();
}

function renderMigrationTable() {
  const { artifact } = state.migration;
  $('migrationTable').innerHTML = artifact.entries
    .map((entry) => {
      const legacyRecord = entry.legacyRecord;
      const block = entry.block;
      const slotText = entry.slot.unique
        ? `${entry.slot.candidates.join('/')}（唯一）`
        : entry.slot.candidates.length
          ? `${entry.slot.candidates.join('/')}（歧义）`
          : '无命中';
      const compText = entry.complement?.passed
        ? entry.complement.reason
        : entry.legacyRecord.complementSection
          ? (entry.reason.includes('互补') ? entry.reason : '互补剖面未通过')
          : '—';
      const delivery = deliveryViewFor(entry);
      const sealCell = entry.classification.kind === TRANSFORM_KIND.INVERTED
        ? entry.sealed
          ? `已封存 ${new Date(entry.sealedAt).toLocaleString('zh-CN', { hour12: false })}<br>${delivery.deliverable ? '可交付' : '不可交付'}`
          : `<button data-seal="${entry.recordId}" class="seal-btn">封存倒置（仅此时段）</button>`
        : `<span class="pill ok">旋转页直接交付</span>`;
      const pick = block?.migration?.mirrorPick?.label ?? '—';
      return `<tr>
        <td>${escapeHtml(entry.recordId)}</td>
        <td>${laneLabel(entry.lane, entry.sealed)}</td>
        <td>${entry.classification.kind === TRANSFORM_KIND.INVERTED ? '观察侧倒置' : '仅旋转'}</td>
        <td>${escapeHtml(slotText)}<br><span class="muted">${escapeHtml(entry.slot.reason)}</span></td>
        <td>${escapeHtml(compText)}</td>
        <td>${escapeHtml(legacyRecord.assemblyNo ?? '—')}</td>
        <td>${escapeHtml(pick)}</td>
        <td>${sealCell}</td>
        <td><a class="note-link" data-note-for="${block ? block.id : `H${entry.recordId}`}" href="javascript:void(0)">${escapeHtml(legacyRecord.note)}</a></td>
      </tr>`;
    })
    .join('');
  bindNotePopovers(activeModel());
  document.querySelectorAll('[data-seal]').forEach((btn) => {
    btn.addEventListener('click', () => sealOne(btn.getAttribute('data-seal')));
  });
}

function sealOne(recordId) {
  try {
    const entry = sealInversion(state.migration.artifact, recordId);
    const block = entry.block;
    if (block) {
      const target = state.migratedModel.blocks.find((b) => b.id === block.id);
      if (target) {
        target.migration.sealed = true;
        target.migration.sealedAt = entry.sealedAt;
      }
    }
    setStatus(`记录 <strong>${recordId}</strong> 的观察侧倒置已封存：此后禁止改判，再判定须凭槽壁复算另立时段。`);
    renderAll();
  } catch (err) {
    setStatus(`<strong style="color:var(--warn)">封存被拒：${err.message}</strong>`);
  }
}

// 留样复核：对每条迁移记录重新跑槽壁复算与互补剖面，与成件里的槽壁对照。
function reviewRetainedSample() {
  if (!state.migration) {
    setStatus('<strong style="color:var(--warn)">请先载入旧版图册并转换，再复核留样。</strong>');
    return;
  }
  const lines = ['留样复核：从技术插图视窗重算「用件页指向的槽壁」', '='.repeat(52)];
  let allMatched = true;
  for (const entry of state.migration.artifact.entries) {
    const record = entry.legacyRecord;
    const recomputed = recomputeSlotWall(state.model, record);
    const storedWall = entry.block?.migration?.slotWall ?? null;
    const comp = record.complementSection
      ? verifyComplementSection(state.model, record, recomputed)
      : { passed: false, reason: '无互补剖面' };
    const matched = entry.lane === LANE.AUTO
      ? storedWall !== null && recomputed.candidates.includes(storedWall) && comp.passed
      : entry.lane === LANE.HOLD && !recomputed.unique;
    if (!matched) allMatched = false;
    lines.push(
      `${entry.recordId} 车道=${entry.lane.padEnd(4)} 复算=[${recomputed.candidates.join('/') || '无'}] ` +
        `成件槽壁=${storedWall ?? '—'} 互补=${comp.passed ? '通过' : '未过'} 一致=${matched}`
    );
    lines.push(`  证据：${recomputed.reason}；${comp.reason}`);
  }
  lines.push(allMatched ? '\n留样全部与槽壁复算一致。' : '\n存在不一致：不得交付，回到挂起车道补证。');
  $('reviewOutput').textContent = lines.join('\n');
  setStatus(allMatched
    ? '留样复核通过：每条迁移结论都能重新查到「用件页指向的槽壁」。'
    : '<strong style="color:var(--warn)">留样复核发现不一致，已阻止交付结论。</strong>');
}

// 「图版仅被旋转」从技术插图视窗切换到真实交付；倒置页未封存则拒绝。
function switchDelivery() {
  if (!state.migration) {
    setStatus('<strong style="color:var(--warn)">尚无迁移成件，不能切换真实交付。</strong>');
    return;
  }
  const blocked = state.migration.artifact.entries.filter((e) => !deliveryViewFor(e).deliverable);
  if (blocked.length) {
    setStatus(
      `<strong style="color:var(--warn)">真实交付被拒：</strong>${blocked.map((e) => e.recordId).join('、')} ` +
        '的观察侧倒置尚未封存；纯旋转页可直接交付，倒置页必须先封存。'
    );
    return;
  }
  state.deliveryMode = true;
  const rotationEntry = state.migration.artifact.entries.find(
    (e) => e.classification.kind === TRANSFORM_KIND.ROTATION_ONLY
  );
  if (rotationEntry) state.view = rotationEntry.classification.view;
  state.showEdgeLabels = false;
  setStatus('已切换到真实交付视图：图版仅被旋转的页直接出图；倒置页按封存成件交付，原装配侧编号与镜中取件方向并存。');
  renderAll();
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
  $('migrateBtn').addEventListener('click', () => runMigration().catch((err) => setStatus(`<strong style="color:var(--warn)">${err.message}</strong>`)));
  $('reviewSampleBtn').addEventListener('click', reviewRetainedSample);
  $('deliveryBtn').addEventListener('click', switchDelivery);
  document.addEventListener('click', (event) => {
    const pop = $('notePopover');
    if (!pop.hidden && !pop.contains(event.target) && !event.target.closest('[data-note-for]')) {
      pop.hidden = true;
    }
  });
}

function populateSymbolSelect() {
  $('symbolSelect').innerHTML = SYMBOL_SET.map(
    (s) => `<option value="${s.id}">${s.name}（${s.id}）</option>`
  ).join('');
}

bindControls();
populateSymbolSelect();
loadSample().catch((err) => setStatus(`<strong style="color:var(--warn)">${err.message}</strong>`));
