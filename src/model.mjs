// 母图模型访问层。所有图块（符号 + 附注）按图块存储，
// 并保留源侧别（edge / joint / arrowSide），供投影视图再定方向与反查原接头。

import { distancePointToSegment } from './geometry.mjs';

export function getEdge(model, edgeId) {
  return model.edges.find((e) => e.id === edgeId) || null;
}

export function getJoint(model, jointId) {
  return model.joints.find((j) => j.id === jointId) || null;
}

export function getBlock(model, blockId) {
  return model.blocks.find((b) => b.id === blockId) || null;
}

export function symmetricEdge(model, edgeId) {
  const mapped = model.symmetry?.map?.[edgeId];
  return mapped ? getEdge(model, mapped) : null;
}

export function symmetricJoint(model, jointId) {
  const joint = getJoint(model, jointId);
  if (!joint || !joint.symmetricWith || joint.symmetricWith === jointId) return null;
  return getJoint(model, joint.symmetricWith);
}

// 从图块上的连接位置反查原接头与其连接边。
export function traceBlockToJoint(model, block) {
  const joint = getJoint(model, block.joint);
  if (!joint) return null;
  return {
    blockId: block.id,
    jointId: joint.id,
    jointType: joint.type,
    sourceEdgeId: block.edge,
    jointEdgeIds: [...joint.edges],
    arrowSide: block.arrowSide,
    anchor: [...block.anchor],
    resolved: block.orientationResolved
  };
}

// 视图空间中一个箭头落点可能命中的母图边；在镜像对称处会返回两条候选边。
export function edgesNearPoint(model, point, fromToFn, tolerance = 6) {
  return model.edges
    .filter((e) => distancePointToSegment(point, fromToFn(e.from), fromToFn(e.to)) <= tolerance)
    .map((e) => e.id);
}
