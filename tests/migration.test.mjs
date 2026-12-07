import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  classifyLegacyTransform,
  recomputeSlotWall,
  verifyComplementSection,
  geometricSideOf,
  planLegacyRecord,
  convertLegacyAtlas,
  sealInversion,
  reAdjudicate,
  serializeArtifact,
  readBackArtifact,
  mergeMigratedBlocks,
  deliveryViewFor,
  toModelCoordinates,
  LANE,
  TRANSFORM_KIND
} from '../src/migration.mjs';
import { verifyAttachment } from '../src/projection.mjs';

const read = async (name) =>
  JSON.parse(await readFile(fileURLToPath(new URL(`../data/${name}`, import.meta.url)), 'utf8'));

const model = await read('sample-part.json');
const legacy = await read('legacy-mirror-atlas.json');
const record = (id) => legacy.records.find((r) => r.id === id);

test('旧页变换分类：镜像为观察侧倒置（det<0），纯旋转不倒置（det>0）', () => {
  const mirrored = classifyLegacyTransform('mirrorX');
  assert.equal(mirrored.kind, TRANSFORM_KIND.INVERTED);
  assert.equal(mirrored.determinant, -1);
  const rotated = classifyLegacyTransform('rotate90');
  assert.equal(rotated.kind, TRANSFORM_KIND.ROTATION_ONLY);
  assert.equal(rotated.determinant, 1);
  assert.equal(classifyLegacyTransform('unknown-transform').kind, TRANSFORM_KIND.UNKNOWN);
});

test('槽壁复算不读页边观察方向：镜像页箭头落点反投影后唯一命中原边', () => {
  const slot = recomputeSlotWall(model, record('LR1'));
  assert.deepEqual(slot.modelAnchor, [-22, 22]);
  assert.equal(slot.unique, true);
  assert.deepEqual(slot.candidates, ['E1']);
  assert.equal(slot.claimedMatches, true);
});

test('互补剖面验证左右件：对称映射且侧别与几何一致才通过', () => {
  const slotLR1 = recomputeSlotWall(model, record('LR1'));
  const ok = verifyComplementSection(model, record('LR1'), slotLR1);
  assert.equal(ok.passed, true);
  assert.equal(geometricSideOf(model, 'E1'), 'left');
  assert.equal(geometricSideOf(model, 'E4'), 'right');

  const tampered = {
    ...record('LR1'),
    complementSection: { edgeId: 'E2', partSide: 'left', note: '伪互补：与槽壁同侧' }
  };
  const bad = verifyComplementSection(model, tampered, slotLR1);
  assert.equal(bad.passed, false);

  const wrongSide = {
    ...record('LR1'),
    complementSection: { edgeId: 'E3', partSide: 'left', note: '伪互补：侧别标反' }
  };
  assert.equal(verifyComplementSection(model, wrongSide, slotLR1).passed, false);
});

test('三车道分配：成套旁证页自动迁移，方位不足页挂起不强认', () => {
  const lr1 = planLegacyRecord(model, record('LR1'));
  assert.equal(lr1.lane, LANE.AUTO);
  assert.ok(lr1.block);
  assert.equal(lr1.block.edge, 'E1');
  assert.equal(lr1.block.migration.assemblyNo, '装配侧 1 号筋');

  const lr3 = planLegacyRecord(model, record('LR3'));
  assert.equal(lr3.lane, LANE.HOLD);
  assert.equal(lr3.block, null);
  assert.match(lr3.reason, /无命中|方位/);
});

test('纯旋转页不进倒置车道，直接可切真实交付', () => {
  const lr4 = planLegacyRecord(model, record('LR4'));
  assert.equal(lr4.classification.kind, TRANSFORM_KIND.ROTATION_ONLY);
  assert.equal(lr4.lane, LANE.AUTO);
  const delivery = deliveryViewFor(lr4);
  assert.equal(delivery.deliverable, true);
  assert.equal(delivery.view, 'rotated90');
});

test('整本转换：自动车道图块可并入模型并通过附着核验，挂起页保留未决菱形', () => {
  const conversion = convertLegacyAtlas(model, legacy);
  assert.equal(conversion.blocks.length, 3);
  assert.deepEqual(conversion.holds.map((h) => h.recordId), ['LR3']);

  const merged = mergeMigratedBlocks(model, conversion);
  const migrated = merged.blocks.find((b) => b.id === 'MLR1');
  assert.equal(migrated.orientationResolved, true);
  for (const viewId of ['front', 'back', 'rotated90']) {
    assert.equal(verifyAttachment(merged, migrated, viewId).passed, true, `MLR1@${viewId}`);
  }
  const hold = merged.blocks.find((b) => b.id === 'HLR3');
  assert.equal(hold.orientationResolved, false);
  assert.equal(hold.arrowSide, 'undecided');
  assert.match(hold.note, /观察侧待作者补证/);
});

test('沿用原装配侧编号，同时给镜中读者正确的取件方向（两者不互相覆盖）', () => {
  const conversion = convertLegacyAtlas(model, legacy);
  const lr1Block = conversion.blocks.find((b) => b.migration.legacyRecordId === 'LR1');
  assert.equal(lr1Block.migration.assemblyNo, '装配侧 1 号筋');
  assert.equal(lr1Block.migration.partSide, 'left');
  // E1 法线 [-1,0] 经 mirrorX 取反为 [1,0]：镜中读者应向右取件。
  assert.deepEqual(lr1Block.migration.mirrorPick.viewNormal, [1, 0]);
  assert.equal(lr1Block.migration.mirrorPick.label, '镜中向右取件');
});

test('观察侧倒置封存只有一个时段：二次封存与事后改判都被拒绝', () => {
  const conversion = convertLegacyAtlas(model, legacy);
  const entry = sealInversion(conversion.artifact, 'LR1');
  assert.equal(entry.sealed, true);
  assert.ok(entry.sealedAt);
  assert.throws(() => sealInversion(conversion.artifact, 'LR1'), /只有一个时段|禁止事后改判/);
  assert.throws(() => reAdjudicate(conversion.artifact, 'LR1'), /改判被拒|槽壁重新复算/);
  // 纯旋转记录不能按倒置封存。
  assert.throws(() => sealInversion(conversion.artifact, 'LR4'), /不是观察侧倒置/);
  // 挂起记录旁证不足，不能封存。
  assert.throws(() => sealInversion(conversion.artifact, 'LR3'), /挂起/);
});

test('误判成本：篡改声言槽壁与复算不符时挂起，且不能封存', () => {
  const plan = planLegacyRecord(model, { ...record('LR1'), claimedSlotWall: 'E2' });
  assert.equal(plan.lane, LANE.HOLD);
  const tampered = {
    ...legacy,
    records: legacy.records.map((r) => (r.id === 'LR1' ? { ...r, claimedSlotWall: 'E2' } : r))
  };
  const conversion = convertLegacyAtlas(model, tampered);
  assert.throws(() => sealInversion(conversion.artifact, 'LR1'), /挂起/);
});

test('侧别与几何冲突时禁止强认，进入挂起车道', () => {
  const plan = planLegacyRecord(model, { ...record('LR1'), partSide: 'right' });
  assert.equal(plan.lane, LANE.HOLD);
  assert.match(plan.reason, /冲突/);
});

test('倒置成件可回读：序列化往返后封存状态与证据保留', () => {
  const conversion = convertLegacyAtlas(model, legacy);
  sealInversion(conversion.artifact, 'LR2');
  const roundTrip = readBackArtifact(serializeArtifact(conversion.artifact));
  const entry = roundTrip.entries.find((e) => e.recordId === 'LR2');
  assert.equal(entry.sealed, true);
  assert.ok(entry.sealedAt);
  assert.equal(entry.block.migration.slotWall, 'E4');
  assert.ok(entry.sealEvidence.length >= 1);
});

test('未封存的倒置页不能切真实交付，封存后才可交付；挂起页不阻断', () => {
  const conversion = convertLegacyAtlas(model, legacy);
  const before = conversion.artifact.entries.find((e) => e.recordId === 'LR1');
  assert.equal(deliveryViewFor(before).deliverable, false);
  const hold = conversion.artifact.entries.find((e) => e.recordId === 'LR3');
  assert.equal(deliveryViewFor(hold).deliverable, true, '挂起记录不产出交付件，不阻断其他页');
  sealInversion(conversion.artifact, 'LR1');
  assert.equal(deliveryViewFor(before).deliverable, true);
  assert.equal(deliveryViewFor(before).view, 'back');
});

test('页边证据丢失不影响迁移：marginObservation 完全不参与槽壁判定', () => {
  // 记录本身不含页边观察方向；即使页边标注被裁切，槽壁复算结果不变。
  const withoutMargin = { ...record('LR1') };
  assert.equal(withoutMargin.marginObservation, undefined);
  const slot = recomputeSlotWall(model, withoutMargin);
  assert.deepEqual(slot.candidates, ['E1']);
});

test('反投影回母图坐标：镜像页 LR2 的落点回到 E4 所在的 +22 位置', () => {
  assert.deepEqual(toModelCoordinates('mirrorX', [-22, 22]), [22, 22]);
  // rotate90: (x,y)->(-y,x)，页面点 (-22,-22) 反投影回母图 (-22,22)（E1）。
  assert.deepEqual(toModelCoordinates('rotate90', [-22, -22]), [-22, 22]);
});
