// 纯字符串 SVG 渲染：不依赖 DOM，Node 测试与浏览器共用。

import { determinant } from './geometry.mjs';
import {
  projectPoint,
  projectEdge,
  viewMatrix,
  placeBlockSemantic,
  placeBlockPreserveSource
} from './projection.mjs';
import { buildWeldingMarkup, ARROW_SIDE } from './symbols.mjs';

const PAD = 70;

function boundsOf(points) {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  return {
    minX: Math.min(...xs) - PAD,
    minY: Math.min(...ys) - PAD,
    maxX: Math.max(...xs) + PAD,
    maxY: Math.max(...ys) + PAD
  };
}

function matrixAttr(m) {
  const [a, b, c, d, e, f] = m;
  return `matrix(${a} ${b} ${c} ${d} ${e} ${f})`;
}

// 朴素镜像：图块整体套矩阵，连文字一起被翻反，用于对照“分别运输”的必要性。
function buildNaiveGroup(model, block, viewId) {
  const front = placeBlockSemantic(model, block, 'front');
  const m = viewMatrix(viewId);
  return `<g transform="${matrixAttr(m)}">${buildWeldingMarkup(front)}</g>`;
}

function buildBadge(placement) {
  const [x, y] = placement.arrowTip;
  const label = placement.orientationResolved
    ? `箭头侧 ${placement.arrowSide}`
    : '未决 ◇ 待补证';
  const cls = placement.orientationResolved ? 'badge badge-resolved' : 'badge badge-pending';
  return `
    <circle class="attach-dot" cx="${x}" cy="${y}" r="4"/>
    <g class="${cls}" transform="translate(${x + 8}, ${y - 14})">
      <rect x="0" y="-13" width="${label.length * 12 + 12}" height="20" rx="4"/>
      <text x="6" y="2">${label}</text>
    </g>`;
}

export function renderScene(options) {
  const {
    model,
    viewId = 'front',
    strategy = 'semantic',
    showEdgeLabels = true,
    showBadges = true,
    highlightEdgeIds = [],
    selectedBlockId = null
  } = options;

  const m = viewMatrix(viewId);
  const outline = model.outline.map((p) => projectPoint(viewId, p));
  const bounds = boundsOf(outline);
  const width = bounds.maxX - bounds.minX;
  const height = bounds.maxY - bounds.minY;
  const parts = [];

  parts.push(`<g class="part-outline">
    <polygon points="${outline.map((p) => p.join(',')).join(' ')}"/>
  </g>`);

  // 对称面提示线。
  const symTop = projectPoint(viewId, [0, 68]);
  const symBottom = projectPoint(viewId, [0, -24]);
  parts.push(
    `<line class="symmetry-line" x1="${symTop[0]}" y1="${symTop[1]}" x2="${symBottom[0]}" y2="${symBottom[1]}"/>`
  );
  const symLabel = projectPoint(viewId, [4, 70]);
  parts.push(
    `<text class="symmetry-label" x="${symLabel[0]}" y="${symLabel[1]}">对称面 x=0</text>`
  );

  for (const edge of model.edges) {
    const pe = projectEdge(viewId, edge);
    const hot = highlightEdgeIds.includes(edge.id);
    parts.push(
      `<line class="joint-edge${hot ? ' edge-hot' : ''}" data-edge-id="${edge.id}" data-joint="${edge.joint}"
        x1="${pe.from[0]}" y1="${pe.from[1]}" x2="${pe.to[0]}" y2="${pe.to[1]}"/>`
    );
    if (showEdgeLabels) {
      const mid = [(pe.from[0] + pe.to[0]) / 2, (pe.from[1] + pe.to[1]) / 2];
      const lx = mid[0] + pe.normal[0] * 16;
      const ly = mid[1] + pe.normal[1] * 16 + 4;
      parts.push(
        `<g class="edge-label" data-edge-id="${edge.id}">
          <circle cx="${mid[0] + pe.normal[0] * 12}" cy="${mid[1] + pe.normal[1] * 12}" r="9"/>
          <text x="${lx}" y="${ly}" text-anchor="middle">${edge.label}</text>
        </g>`
      );
    }
  }

  for (const block of model.blocks) {
    const selected = block.id === selectedBlockId ? ' block-selected' : '';
    if (strategy === 'naive') {
      parts.push(`<g class="block-layer naive-layer${selected}">${buildNaiveGroup(model, block, viewId)}</g>`);
      continue;
    }
    const placement =
      strategy === 'preserve'
        ? placeBlockPreserveSource(model, block, viewId)
        : placeBlockSemantic(model, block, viewId);
    parts.push(
      `<g class="block-layer${selected}${placement.textMirrored ? ' text-mirrored' : ''}">
        ${buildWeldingMarkup(placement)}${showBadges ? buildBadge(placement) : ''}
      </g>`
    );
  }

  return `<svg class="scene" viewBox="${bounds.minX} ${bounds.minY} ${width} ${height}"
    xmlns="http://www.w3.org/2000/svg" data-view="${viewId}" data-strategy="${strategy}"
    data-mirrored="${determinant(m) < 0}">${parts.join('')}</svg>`;
}

// 操作流程第一步：在连接边上放置一个新示意符号，返回带源侧别的新图块（不修改模型）。
export function buildBlockFromEdge(model, edgeId, symbolId, clientPoint, toModelFn) {
  const edge = model.edges.find((e) => e.id === edgeId);
  if (!edge) throw new Error(`连接边不存在: ${edgeId}`);
  const anchorModel = toModelFn ? toModelFn(clientPoint) : midpoint(edge);
  const seq = model.blocks.length + 1;
  return {
    id: `U${seq}`,
    symbol: symbolId,
    joint: edge.joint,
    edge: edge.id,
    anchor: anchorModel,
    arrowSide: ARROW_SIDE.A,
    bias: { x: edge.normal[0] * 12, y: -26 },
    note: `操作者放置：${edge.id} 边 ${symbolId}`,
    orientationResolved: true,
    contractedSide: null
  };
}

function midpoint(edge) {
  return [(edge.from[0] + edge.to[0]) / 2, (edge.from[1] + edge.to[1]) / 2];
}
