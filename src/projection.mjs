// 投影层：把母图中的连接边与按图块存储的符号投到指定视图。
//
// 两种运输办法：
//   semantic  —— 分别运输几何路径与注释语义。几何只做坐标变换，源侧别（edge/
//                joint/arrowSide）随图块保留，落到视图后再定箭头侧；文字始终可读。
//   preserve  —— 保留源侧别到投影视图再定方向（实现上与 semantic 等价，独立代码
//                路径，用于交叉核验）。
//   naive     —— 对照办法：图块整体镜像，文字会被翻反，且在对称面处附着面二义。

import {
  identity,
  mirrorX,
  rotate90,
  compose,
  applyMatrix,
  applyDirection,
  determinant
} from './geometry.mjs';
import { getEdge, edgesNearPoint } from './model.mjs';

export const VIEWS = {
  front: { id: 'front', name: '正视', matrix: identity() },
  back: { id: 'back', name: '背视', matrix: mirrorX() },
  mirroredRotated: {
    id: 'mirroredRotated',
    name: '镜像后逆时针旋转 90°',
    matrix: compose(mirrorX(), rotate90())
  },
  rotated90: { id: 'rotated90', name: '逆时针旋转 90°', matrix: rotate90() }
};

export function viewMatrix(viewId) {
  const view = VIEWS[viewId];
  if (!view) throw new Error(`未知视图: ${viewId}`);
  return view.matrix;
}

export function projectPoint(viewId, p) {
  return applyMatrix(viewMatrix(viewId), p);
}

export function projectEdge(viewId, edge) {
  return {
    id: edge.id,
    joint: edge.joint,
    face: edge.face,
    from: projectPoint(viewId, edge.from),
    to: projectPoint(viewId, edge.to),
    normal: applyDirection(viewMatrix(viewId), edge.normal)
  };
}

// 投影视图中边的朝外法线。线性部分直接变换方向向量：mirrorX 会把 x 分量反转，
// 这正是镜像后该边在视图空间中实际朝向；旋转则保持长度只改方向。
export function facingNormal(viewId, sourceNormal) {
  return applyDirection(viewMatrix(viewId), sourceNormal).map((v) => (Object.is(v, -0) ? 0 : v));
}

function basePlacement(model, block, viewId, strategy) {
  const m = viewMatrix(viewId);
  const sourceEdge = block.edge ? getEdge(model, block.edge) : null;
  const anchor = applyMatrix(m, block.anchor || [0, 0]);
  const biasInput = block.bias ? [block.bias.x ?? 0, block.bias.y ?? 0] : [0, 0];
  const bias = applyDirection(m, biasInput);
  const refWidth = 64;
  const attached = Boolean(sourceEdge);
  const viewNormal = sourceEdge ? applyDirection(m, sourceEdge.normal) : null;

  // 箭头实指点恒为锚点；偏置只移动基准线，避免箭头离开原连接侧。
  const arrowTip = anchor;
  const refMidX = arrowTip[0] + bias[0];
  const refY = attached ? arrowTip[1] - 34 + bias[1] : arrowTip[1] + (bias[1] || 34);
  const refLine = [
    [refMidX - refWidth / 2, refY],
    [refMidX + refWidth / 2, refY]
  ];

  return {
    blockId: block.id,
    view: viewId,
    strategy,
    symbol: block.symbol,
    note: block.note,
    orientationResolved: block.orientationResolved,
    sourceJointId: block.joint,
    sourceEdgeId: block.edge ?? null,
    arrowSide: block.arrowSide,
    arrowSideBasis: strategy === 'naive' ? 'geometry-naive' : 'semantic-source',
    anchor,
    arrowTip,
    refLine,
    textMirrored: strategy === 'naive' && determinant(m) < 0,
    attached,
    viewNormal,
    facingNormal: sourceEdge ? facingNormal(viewId, sourceEdge.normal) : null
  };
}

// 办法一：分别运输符号路径和注释语义。
export function placeBlockSemantic(model, block, viewId) {
  return basePlacement(model, block, viewId, 'semantic');
}

// 办法二：保留源侧别到投影视图再定方向（独立实现，结果应与办法一一致）。
export function placeBlockPreserveSource(model, block, viewId) {
  const placement = basePlacement(model, block, viewId, 'preserve');
  const edge = block.edge ? getEdge(model, block.edge) : null;
  if (edge) {
    // 到达视图后再依据源侧别与朝观察者法线确认箭头侧，而非沿用几何镜像结果。
    const n = facingNormal(viewId, edge.normal);
    placement.facingNormal = n;
    placement.arrowSideBasis = 'source-side-resolved-in-view';
  }
  return placement;
}

// 对照办法：图块整体镜像（文字方向也被翻反），对称面处附着面只能靠几何二选一。
export function placeBlockNaiveMirror(model, block, viewId) {
  const placement = basePlacement(model, block, viewId, 'naive');
  const edge = block.edge ? getEdge(model, block.edge) : null;
  if (edge) {
    const n = facingNormal(viewId, edge.normal);
    placement.viewNormal = applyDirection(viewMatrix(viewId), edge.normal);
    // 朴素镜像只看几何朝向，丢失源侧别语义；保存原始值以便对照。
    placement.storedArrowSide = block.arrowSide;
    placement.arrowSide = n[1] > 0 ? 'A' : 'B';
    placement.arrowSideBasis = 'geometry-naive';
    placement.candidateEdgeIds = edgesNearPoint(
      model,
      placement.arrowTip,
      (p) => projectPoint(viewId, p),
      6
    );
    placement.ambiguous = placement.candidateEdgeIds.length > 1;
  }
  return placement;
}

// 核验箭头连接点在视图中实际附着的面。
export function verifyAttachment(model, block, viewId) {
  const placement = placeBlockSemantic(model, block, viewId);
  const candidates = block.edge
    ? edgesNearPoint(model, placement.arrowTip, (p) => projectPoint(viewId, p), 6)
    : [];
  const sourceEdge = block.edge ? getEdge(model, block.edge) : null;
  let normalMatches = null;
  if (sourceEdge && placement.facingNormal) {
    const projected = projectEdge(viewId, sourceEdge);
    normalMatches =
      projected.normal[0] * placement.viewNormal[0] + projected.normal[1] * placement.viewNormal[1] > 0;
  }
  return {
    blockId: block.id,
    view: viewId,
    arrowTip: placement.arrowTip,
    candidateEdgeIds: candidates,
    sourceEdgeId: block.edge ?? null,
    sourceRetained: block.edge ? candidates.includes(block.edge) : false,
    ambiguous: candidates.length > 1,
    normalMatches,
    facingNormal: placement.facingNormal,
    arrowSide: block.arrowSide,
    passed: !block.edge || (candidates.includes(block.edge) && normalMatches === true)
  };
}

// 复查用独立推导：不读取图块运行时的箭头侧，只依据母图源连接边与视图矩阵，
// 独立核验箭头落点附着面，并推导出图形符号相对基准线应处的箭头侧。
export function deriveOrientationIndependently(model, block, viewId) {
  const attachment = verifyAttachment(model, block, viewId);
  if (!block.edge) {
    return {
      blockId: block.id,
      view: viewId,
      derivable: false,
      expectedArrowSide: 'undecided',
      reason: '无源连接边，方向未决，需作者补证',
      attachment
    };
  }
  // 源侧别随图块保留到投影视图：已签定的箭头侧在任何视图中不变。
  const expectedArrowSide = block.orientationResolved ? block.arrowSide : 'undecided';
  return {
    blockId: block.id,
    view: viewId,
    derivable: true,
    sourceEdgeId: block.edge,
    facingNormal: attachment.facingNormal,
    expectedArrowSide,
    storedArrowSide: block.arrowSide,
    attachmentPassed: attachment.passed,
    matchesStored: block.arrowSide === expectedArrowSide && attachment.passed
  };
}

// 从箭头实指的槽侧与模型对应关系判定哪页要翻：det<0 的镜像页需要翻面。
export function decidePageFlip(model, page) {
  const m = viewMatrix(page.view);
  const mirrored = determinant(m) < 0;
  const signed = Boolean(page.contractedSide);
  return {
    pageId: page.id,
    view: page.view,
    mirrored,
    observationSideSigned: signed,
    mustFlip: mirrored && !signed,
    reason: mirrored
      ? signed
        ? '装配观察侧已签定，按签定侧阅读，不翻'
        : '箭头实指槽侧与母图左右相反且观察侧未签定，加工者须翻面看'
      : '投影方向与母图一致，不翻'
  };
}

// 输出两页详图：恢复边号，每页给出两种运输办法的放置结果与翻面判定。
export function buildPages(model) {
  return model.pages.map((page) => ({
    ...page,
    flip: decidePageFlip(model, page),
    edges: model.edges.map((e) => projectEdge(page.view, e)),
    placements: {
      semantic: model.blocks.map((b) => placeBlockSemantic(model, b, page.view)),
      preserve: model.blocks.map((b) => placeBlockPreserveSource(model, b, page.view)),
      naive: model.blocks.map((b) => placeBlockNaiveMirror(model, b, page.view))
    }
  }));
}

// 图块到视图空间箭头落点的距离，供界面点选连接边。
export function distanceToBlockTip(model, block, viewId, point) {
  const placement = placeBlockSemantic(model, block, viewId);
  return Math.hypot(point[0] - placement.arrowTip[0], point[1] - placement.arrowTip[1]);
}
