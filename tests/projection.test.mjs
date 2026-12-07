import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import {
  VIEWS,
  projectPoint,
  placeBlockSemantic,
  placeBlockPreserveSource,
  placeBlockNaiveMirror,
  verifyAttachment,
  deriveOrientationIndependently,
  decidePageFlip,
  buildPages,
  facingNormal
} from '../src/projection.mjs';
import { getBlock, traceBlockToJoint, symmetricJoint } from '../src/model.mjs';
import { determinant, compose, mirrorX, rotate90 } from '../src/geometry.mjs';

const model = JSON.parse(
  await readFile(fileURLToPath(new URL('../data/sample-part.json', import.meta.url)), 'utf8')
);
const B1 = getBlock(model, 'B1');
const B2 = getBlock(model, 'B2');
const B3 = getBlock(model, 'B3');

test('背视为镜像矩阵：行列式为负，正视保持定向', () => {
  assert.equal(determinant(VIEWS.front.matrix), 1);
  assert.equal(determinant(VIEWS.back.matrix), -1);
  assert.deepEqual(compose(mirrorX(), rotate90()), VIEWS.mirroredRotated.matrix);
});

test('镜像视图中左右互换、上下不变；镜像后再逆时针旋转 90°', () => {
  assert.deepEqual(projectPoint('back', [-22, 22]), [22, 22]);
  assert.deepEqual(projectPoint('mirroredRotated', [-22, 22]), [22, -22]);
});

test('办法一与办法二给出相同的语义放置结果（分别运输 = 保留源侧别再定向）', () => {
  for (const viewId of ['front', 'back', 'mirroredRotated']) {
    for (const block of model.blocks) {
      const a = placeBlockSemantic(model, block, viewId);
      const b = placeBlockPreserveSource(model, block, viewId);
      assert.equal(a.arrowSide, b.arrowSide, `${block.id}@${viewId} 箭头侧一致`);
      assert.deepEqual(a.arrowTip, b.arrowTip, `${block.id}@${viewId} 箭头落点一致`);
      assert.deepEqual(a.refLine, b.refLine, `${block.id}@${viewId} 基准线一致`);
      assert.equal(a.textMirrored, false, '语义运输下文字始终可读');
    }
  }
});

test('箭头仍指向原连接侧：背视与镜像+90°后附着核验通过', () => {
  for (const viewId of ['front', 'back', 'mirroredRotated', 'rotated90']) {
    for (const block of [B1, B2]) {
      const result = verifyAttachment(model, block, viewId);
      assert.equal(result.passed, true, `${block.id}@${viewId} 附着核验`);
      assert.ok(result.candidateEdgeIds.includes(block.edge), `${block.id}@${viewId} 仍命中原边`);
      assert.equal(result.ambiguous, false, `${block.id}@${viewId} 附着面不歧义`);
    }
  }
});

test('连续变换未让焊缝符号指向侧与承载几何互换', () => {
  const front = placeBlockSemantic(model, B1, 'front');
  const chained = placeBlockSemantic(model, B1, 'mirroredRotated');
  assert.equal(chained.arrowSide, front.arrowSide, '箭头侧语义不随变换改变');
  const expectedTip = projectPoint('mirroredRotated', B1.anchor);
  assert.deepEqual(chained.arrowTip, expectedTip, '箭头落点仅随几何变换移动');
});

test('朴素镜像会翻反文字并改用几何朝向，作为对照暴露语义丢失', () => {
  const naive = placeBlockNaiveMirror(model, B1, 'back');
  assert.equal(naive.textMirrored, true);
  assert.equal(naive.arrowSideBasis, 'geometry-naive');
  const semantic = placeBlockSemantic(model, B1, 'back');
  assert.equal(semantic.textMirrored, false);
  assert.equal(semantic.arrowSide, 'A', '语义运输保留签定的箭头侧 A');
});

test('未决符号在去掉方向标记后保留，独立推导给出 undecided', () => {
  const placement = placeBlockSemantic(model, B3, 'back');
  assert.equal(placement.orientationResolved, false);
  assert.equal(placement.arrowSide, 'undecided');
  const derived = deriveOrientationIndependently(model, B3, 'back');
  assert.equal(derived.expectedArrowSide, 'undecided');
  assert.equal(derived.derivable, false);
});

test('独立推导的运行值与预期箭头侧一致', () => {
  for (const viewId of ['front', 'back', 'mirroredRotated']) {
    for (const block of [B1, B2]) {
      const derived = deriveOrientationIndependently(model, block, viewId);
      assert.equal(derived.matchesStored, true, `${block.id}@${viewId}`);
      assert.equal(derived.expectedArrowSide, 'A');
      assert.equal(derived.attachmentPassed, true);
    }
  }
});

test('两页输出含恢复的边号，并据箭头实指槽侧判定背视页要翻', () => {
  const pages = buildPages(model);
  assert.equal(pages.length, 2);
  for (const page of pages) {
    assert.equal(page.edges.length, 4, '边号恢复后每页四条连接边');
  }
  assert.equal(decidePageFlip(model, model.pages[0]).mustFlip, false, '正视页不翻');
  assert.equal(decidePageFlip(model, model.pages[1]).mustFlip, true, '背视页要翻');
  const p2 = pages.find((p) => p.id === 'P2');
  assert.equal(p2.flip.mirrored, true);
  assert.equal(p2.flip.observationSideSigned, false);
});

test('对称接头上相同符号以箭头连接点区分实际附着面', () => {
  const j1 = verifyAttachment(model, B1, 'back');
  const j2 = verifyAttachment(model, B2, 'back');
  assert.deepEqual(j1.arrowTip, [22, 22]);
  assert.deepEqual(j2.arrowTip, [-22, 22]);
  assert.notDeepEqual(j1.arrowTip, j2.arrowTip);
  assert.equal(j1.sourceEdgeId, 'E1');
  assert.equal(j2.sourceEdgeId, 'E4');
  assert.ok(symmetricJoint(model, 'J1')?.id === 'J2');
});

test('按图块存储的符号可从连接位置反查原接头', () => {
  const trace = traceBlockToJoint(model, B1);
  assert.equal(trace.jointId, 'J1');
  assert.equal(trace.sourceEdgeId, 'E1');
  assert.deepEqual(trace.jointEdgeIds, ['E1', 'E2']);
  assert.equal(trace.arrowSide, 'A');
});

test('朝观察者法线在镜像视图取反、在旋转视图保持', () => {
  assert.deepEqual(facingNormal('front', [-1, 0]), [-1, 0]);
  assert.deepEqual(facingNormal('back', [-1, 0]), [1, 0]);
  assert.deepEqual(facingNormal('rotated90', [-1, 0]), [0, -1]);
});
