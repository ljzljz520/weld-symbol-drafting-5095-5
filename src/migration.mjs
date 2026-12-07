// 镜面图册（旧版）→ 焊缝图形符号项目的部件侧别迁移。
//
// 分配策略（三车道，依据「用件页指向的槽壁」复算，不以页边标注为准）：
//   auto     —— 槽壁复算唯一、且互补剖面能验证左右件：直接迁移为可渲染图块，
//                沿用原装配侧编号，并另外给出镜中读者的取件方向。
//   hold     —— 方位不足（无槽壁/复算歧义/互补剖面缺失或矛盾）：强认侧别会领错
//                零件，故保留未决（◇），只等待该页的人工标注，不拖已有成套旁证的页。
//   seal     —— 「观察侧倒置」只有一个时段：判一次、留下可回读成件后封存，
//                封存记录不允许事后改判；再判定必须凭槽壁重新复算后另立时段。
//
// 纯旋转页（图版仅被旋转，det > 0）不存在左右倒置，不进倒置车道，
// 只在技术插图视窗与真实交付之间切换。

import { determinant, applyMatrix, applyDirection, invert, distancePointToSegment } from './geometry.mjs';
import { viewMatrix } from './projection.mjs';
import { getEdge } from './model.mjs';

export const TRANSFORM_KIND = {
  ROTATION_ONLY: 'rotation-only',
  INVERTED: 'inverted',
  UNKNOWN: 'unknown'
};

export const LANE = { AUTO: 'auto', HOLD: 'hold', SEAL: 'seal' };

const SLOT_TOLERANCE = 6;
const MIGRATION_SOURCE = 'legacy-mirror-atlas';

// 旧页变换 → 本项目视图。仅收录可回读的两种：镜像（观察侧倒置）与纯旋转。
const LEGACY_TRANSFORMS = {
  mirrorX: { view: 'back', kind: TRANSFORM_KIND.INVERTED },
  rotate90: { view: 'rotated90', kind: TRANSFORM_KIND.ROTATION_ONLY }
};

export function classifyLegacyTransform(transform) {
  const known = LEGACY_TRANSFORMS[transform];
  if (!known) return { view: null, kind: TRANSFORM_KIND.UNKNOWN, determinant: null };
  const det = determinant(viewMatrix(known.view));
  return { view: known.view, kind: known.kind, determinant: det };
}

function edgeCenter(edge) {
  return [(edge.from[0] + edge.to[0]) / 2, (edge.from[1] + edge.to[1]) / 2];
}

// 旧页箭头落点 → 母图模型坐标。
export function toModelCoordinates(transform, pagePoint) {
  const { view } = classifyLegacyTransform(transform);
  if (!view) return null;
  return applyMatrix(invert(viewMatrix(view)), pagePoint);
}

// 槽壁复算：旧页箭头落点 → 母图坐标 → 模型内各连接边距离。
// 返回按距离排序的候选边，以及唯一命中判定。页边观察方向在此完全不参与。
export function recomputeSlotWall(model, record) {
  const classification = classifyLegacyTransform(record.transform);
  if (classification.kind === TRANSFORM_KIND.UNKNOWN) {
    return {
      recordId: record.id,
      modelAnchor: null,
      candidates: [],
      unique: false,
      claimedEdgeId: record.claimedSlotWall ?? null,
      claimedMatches: false,
      reason: '旧页变换无法识别，不能回读到母图'
    };
  }
  const modelAnchor = toModelCoordinates(record.transform, record.anchor);
  const ranked = model.edges
    .map((edge) => ({ edgeId: edge.id, distance: distancePointToSegment(modelAnchor, edge.from, edge.to) }))
    .filter((c) => c.distance <= SLOT_TOLERANCE)
    .sort((a, b) => a.distance - b.distance);
  const candidates = ranked.map((c) => c.edgeId);
  const unique = candidates.length === 1;
  const claimedEdgeId = record.claimedSlotWall ?? null;
  const claimedMatches = claimedEdgeId ? candidates.includes(claimedEdgeId) : false;
  return {
    recordId: record.id,
    view: classification.view,
    transformKind: classification.kind,
    modelAnchor,
    candidates,
    unique,
    claimedEdgeId,
    claimedMatches,
    reason: unique
      ? `槽壁复算唯一命中 ${candidates[0]}`
      : candidates.length > 1
        ? `槽壁复算歧义：${candidates.join('/')} 等距，方位不足`
        : '槽壁复算无命中边'
  };
}

// 用互补剖面验证左右件：互补边须存在、几何上落在对侧零件上，
// 且互补剖面声明的侧别与几何位置一致。注意对称面 map 描述的是同一接头两壁
// （E1↔E2），而互补剖面取的是另一筋的外侧壁（如 E1 ↔ E3），故按几何侧别交叉验证。
export function verifyComplementSection(model, record, slot) {
  const comp = record.complementSection;
  const claimed = slot.claimedEdgeId;
  if (!comp || !comp.edgeId) {
    return { passed: false, reason: '缺互补剖面，无法交叉验证左右件' };
  }
  const compEdge = getEdge(model, comp.edgeId);
  if (!compEdge) return { passed: false, reason: `互补边 ${comp.edgeId} 在母图中不存在` };
  const claimedSide = geometricSideOf(model, claimed);
  const compSide = geometricSideOf(model, comp.edgeId);
  if (compSide === 'unknown' || claimedSide === 'unknown') {
    return { passed: false, reason: '槽壁或互补边几何侧别无法判定' };
  }
  if (compSide === claimedSide) {
    return { passed: false, reason: `互补边 ${comp.edgeId} 与槽壁 ${claimed} 同在 ${compSide} 侧，不能互证左右件` };
  }
  if (comp.partSide && comp.partSide !== compSide) {
    return { passed: false, reason: `互补剖面侧别 ${comp.partSide} 与几何位置 ${compSide} 矛盾` };
  }
  return {
    passed: true,
    reason: `互补剖面 ${comp.edgeId}（${compSide} 件）与槽壁 ${claimed}（${claimedSide} 件）互为对照`
  };
}

// 由母图几何直接读出一条边所属的左右件：x 中心在对称面哪一侧。
export function geometricSideOf(model, edgeId) {
  const edge = getEdge(model, edgeId);
  if (!edge) return 'unknown';
  const [cx] = edgeCenter(edge);
  if (Math.abs(cx) < 1e-9) return 'center';
  return cx < 0 ? 'left' : 'right';
}

function sideConsistent(model, record, slotEdgeId) {
  if (!record.partSide) return { consistent: true, geometric: 'unknown' };
  const geometric = geometricSideOf(model, slotEdgeId);
  return { consistent: geometric === 'center' || geometric === 'unknown' || geometric === record.partSide, geometric };
}

// 镜中读者的取件方向：从已复算确认的槽壁法线，经该页视图矩阵变换，
// 得到读者在该页视角下应朝哪个方向取件。原装配侧编号另存、不被覆盖。
function mirrorPickDirection(model, viewId, edgeId) {
  const edge = getEdge(model, edgeId);
  if (!edge) return null;
  const normalInView = applyDirection(viewMatrix(viewId), edge.normal).map((v) => (Object.is(v, -0) ? 0 : v));
  const axis = Math.abs(normalInView[0]) >= Math.abs(normalInView[1]) ? 'x' : 'y';
  const sign = axis === 'x' ? normalInView[0] : normalInView[1];
  const label =
    axis === 'x' ? (sign < 0 ? '镜中向左取件' : '镜中向右取件') : sign < 0 ? '镜中向下取件' : '镜中向上取件';
  return { viewNormal: normalInView, axis, direction: sign < 0 ? -1 : 1, label };
}

function buildMigratedBlock(model, record, slot, classification, laneMeta) {
  const edgeId = slot.unique ? slot.candidates[0] : slot.claimedEdgeId;
  const edge = edgeId ? getEdge(model, edgeId) : null;
  const joint = edge ? edge.joint : record.joint ?? null;
  const modelAnchor = slot.modelAnchor;
  const bias = edge ? { x: edge.normal[0] * 12, y: -26 } : { x: 0, y: 34 };
  const pick = edge ? mirrorPickDirection(model, classification.view, edge.id) : null;
  return {
    id: `M${record.id}`,
    symbol: record.symbol,
    joint,
    edge: edge ? edge.id : null,
    anchor: modelAnchor,
    arrowSide: edge ? 'A' : 'undecided',
    bias,
    note: record.note,
    orientationResolved: Boolean(edge),
    contractedSide: null,
    migration: {
      source: MIGRATION_SOURCE,
      legacyRecordId: record.id,
      legacyPageId: record.pageId,
      lane: laneMeta.lane,
      transform: legacyTransformName(classification),
      assemblyNo: record.assemblyNo ?? null,
      partSide: record.partSide ?? null,
      geometricSide: edge ? geometricSideOf(model, edge.id) : 'unknown',
      slotWall: edge ? edge.id : null,
      slotCandidates: slot.candidates,
      complement: record.complementSection ?? null,
      observationInverted: Boolean(record.observationInverted),
      sealed: laneMeta.sealed ?? false,
      sealedAt: laneMeta.sealedAt ?? null,
      mirrorPick: pick,
      historyNote: record.note,
      evidence: laneMeta.evidence
    }
  };
}

function legacyTransformName(classification) {
  return classification.view === 'back' ? 'mirrorX' : classification.view === 'rotated90' ? 'rotate90' : 'unknown';
}

// 单条旧记录的车道分配。auto/hold 可重复复算；inverted 的封存是一次性动作。
export function planLegacyRecord(model, record) {
  const classification = classifyLegacyTransform(record.transform);
  const slot = recomputeSlotWall(model, record);
  const base = { recordId: record.id, pageId: record.pageId, classification, slot };

  if (classification.kind === TRANSFORM_KIND.UNKNOWN) {
    return { ...base, lane: LANE.HOLD, reason: slot.reason, block: null };
  }

  // 方位不足：无槽壁声言、复算不唯一，或复算与声言不符 → 不强认。
  if (!slot.claimedEdgeId || !slot.unique || !slot.claimedMatches) {
    return {
      ...base,
      lane: LANE.HOLD,
      reason: slot.unique
        ? `复算命中 ${slot.candidates.join('/')} 与用件页声言槽壁 ${slot.claimedEdgeId ?? '（缺）'} 不符，挂起待手标`
        : slot.reason,
      block: null
    };
  }

  const side = sideConsistent(model, record, slot.claimedEdgeId);
  const complement = verifyComplementSection(model, record, slot);
  const evidence = [
    `槽壁复算：箭头落点 ${JSON.stringify(slot.modelAnchor)} 唯一命中 ${slot.claimedEdgeId}`,
    `侧别核对：声言 ${record.partSide ?? '未注'} / 几何 ${side.geometric}`,
    `互补剖面：${complement.reason}`
  ];

  if (!side.consistent || !complement.passed) {
    return {
      ...base,
      lane: LANE.HOLD,
      reason: !side.consistent
        ? `声言侧别 ${record.partSide} 与几何侧别 ${side.geometric} 冲突，禁止强认`
        : complement.reason,
      complement,
      block: null
    };
  }

  const block = buildMigratedBlock(model, record, slot, classification, {
    lane: LANE.AUTO,
    evidence
  });
  return {
    ...base,
    lane: LANE.AUTO,
    reason: classification.kind === TRANSFORM_KIND.ROTATION_ONLY
      ? '图版仅被旋转：无左右倒置，直接切到真实交付'
      : '槽壁与互补剖面成套旁证齐备，自动迁移（观察侧倒置待封存）',
    complement,
    block
  };
}

// 「观察侧倒置」封存：同一记录只有一个时段。封存后改判一律拒绝；
// 要换结论只能凭用件页槽壁重新复算、另立时段（新记录）。
export function sealInversion(artifact, legacyRecordId, options = {}) {
  const entry = artifact.entries.find((e) => e.recordId === legacyRecordId);
  if (!entry) throw new Error(`迁移成件中没有记录 ${legacyRecordId}`);
  if (entry.classification.kind !== TRANSFORM_KIND.INVERTED) {
    throw new Error(`记录 ${legacyRecordId} 不是观察侧倒置，无需封存`);
  }
  if (entry.sealed) {
    throw new Error(
      `记录 ${legacyRecordId} 已在 ${entry.sealedAt} 封存：观察侧倒置只有一个时段，禁止事后改判；` +
        '若要换结论，请凭用件页指向的槽壁重新复算后另立时段'
    );
  }
  if (entry.lane !== LANE.AUTO) {
    throw new Error(`记录 ${legacyRecordId} 处于挂起车道，旁证不足，不能封存倒置结论`);
  }
  entry.sealed = true;
  entry.sealedAt = options.at ?? new Date().toISOString();
  entry.sealEvidence = entry.block?.migration?.evidence ?? [];
  if (entry.block) {
    entry.block.migration.sealed = true;
    entry.block.migration.sealedAt = entry.sealedAt;
  }
  return entry;
}

// 事后改判入口：对已封存记录直接拒绝，提高误判成本。
export function reAdjudicate(artifact, legacyRecordId) {
  const entry = artifact.entries.find((e) => e.recordId === legacyRecordId);
  if (!entry) throw new Error(`迁移成件中没有记录 ${legacyRecordId}`);
  if (entry.sealed) {
    throw new Error(
      `改判被拒：${legacyRecordId} 的观察侧倒置已封存。请先以 recomputeSlotWall 凭用件页槽壁复算，` +
        '复算结果另立时段，不得覆盖封存成件'
    );
  }
  return entry;
}

// 旧版转换器入口：整本镜面图册 → 可回读迁移成件 + 可并入项目的图块。
export function convertLegacyAtlas(model, legacy) {
  const entries = legacy.records.map((record) => {
    const plan = planLegacyRecord(model, record);
    return {
      recordId: record.id,
      pageId: record.pageId,
      legacyRecord: record,
      lane: plan.lane,
      reason: plan.reason,
      classification: plan.classification,
      slot: plan.slot,
      complement: plan.complement ?? null,
      sealed: false,
      sealedAt: null,
      block: plan.block
    };
  });
  const artifact = {
    artifactId: `${legacy.atlasId}->welding-symbols`,
    sourceAtlas: legacy.atlasId,
    sourceVersion: legacy.version,
    convertedAt: new Date().toISOString(),
    policy: {
      lanes: [LANE.AUTO, LANE.HOLD, LANE.SEAL],
      inversionSingleWindow: true,
      slotWallRecomputeTolerance: SLOT_TOLERANCE,
      marginObservationIgnored: true
    },
    entries
  };
  return {
    artifact,
    blocks: entries.filter((e) => e.block).map((e) => e.block),
    holds: entries.filter((e) => e.lane === LANE.HOLD).map((e) => ({ recordId: e.recordId, reason: e.reason }))
  };
}

// 成件回读：序列化/反序列化后结构必须仍可解释，封存状态不丢。
export function serializeArtifact(artifact) {
  return JSON.stringify(artifact, null, 2);
}

export function readBackArtifact(text) {
  const parsed = JSON.parse(text);
  if (!parsed.artifactId || !Array.isArray(parsed.entries)) {
    throw new Error('不是可回读的迁移成件：缺少 artifactId/entries');
  }
  for (const entry of parsed.entries) {
    if (entry.sealed && !entry.sealedAt) throw new Error(`记录 ${entry.recordId} 封存状态损坏：缺 sealedAt`);
  }
  return parsed;
}

// 供 UI 渲染：把自动迁移图块并入母图模型；挂起记录以未决菱形占位，
// 保留历史注记为可点击的用件说明。
export function mergeMigratedBlocks(model, conversion) {
  const holdPlaceholders = conversion.holds.map((hold) => {
    const entry = conversion.artifact.entries.find((e) => e.recordId === hold.recordId);
    const legacyAnchor = entry.slot.modelAnchor ?? [0, 0];
    return {
      id: `H${hold.recordId}`,
      symbol: 'undecided',
      joint: null,
      edge: null,
      anchor: legacyAnchor,
      arrowSide: 'undecided',
      bias: { x: 0, y: 34 },
      note: entry.legacyRecord?.note ?? hold.reason,
      orientationResolved: false,
      contractedSide: null,
      migration: {
        source: MIGRATION_SOURCE,
        legacyRecordId: hold.recordId,
        lane: LANE.HOLD,
        historyNote: entry.legacyRecord?.note ?? null,
        holdReason: hold.reason
      }
    };
  });
  return { ...model, blocks: [...model.blocks, ...conversion.blocks, ...holdPlaceholders] };
}

// 纯旋转页的真实交付切换：det > 0 直接出交付视图；镜像页必须走完倒置封存。
// hold 车道记录方位不足、本就不产出交付件，不参与交付门，只在交付物中保留未决占位。
export function deliveryViewFor(entry) {
  if (entry.lane === LANE.HOLD) {
    return { deliverable: true, view: null, reason: '挂起记录不产出交付件，保留未决占位，不阻断其他页交付' };
  }
  if (entry.classification.kind === TRANSFORM_KIND.ROTATION_ONLY) {
    return { deliverable: true, view: entry.classification.view, reason: '图版仅被旋转，切换到真实交付视图' };
  }
  if (entry.classification.kind === TRANSFORM_KIND.INVERTED) {
    return {
      deliverable: entry.sealed === true,
      view: entry.sealed ? entry.classification.view : null,
      reason: entry.sealed
        ? '观察侧倒置已封存，可按封存成件交付'
        : '观察侧倒置尚未封存，不能切到真实交付'
    };
  }
  return { deliverable: false, view: null, reason: '变换未知，不能交付' };
}
