import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { renderScene, buildBlockFromEdge } from '../src/renderer.mjs';
import { placeBlockSemantic, verifyAttachment } from '../src/projection.mjs';
import { getBlock } from '../src/model.mjs';

const model = JSON.parse(
  await readFile(fileURLToPath(new URL('../data/sample-part.json', import.meta.url)), 'utf8')
);

test('渲染输出包含四条连接边与可关闭的边号', () => {
  const withLabels = renderScene({ model, viewId: 'front', showEdgeLabels: true });
  const withoutLabels = renderScene({ model, viewId: 'front', showEdgeLabels: false });
  assert.match(withLabels, /data-edge-id="E1"/);
  assert.match(withLabels, /class="edge-label"/);
  assert.doesNotMatch(withoutLabels, /class="edge-label"/);
  assert.match(withLabels, /data-view="front"/);
});

test('两页都能渲染且背视标记为镜像', () => {
  const back = renderScene({ model, viewId: 'back' });
  assert.match(back, /data-mirrored="true"/);
  const front = renderScene({ model, viewId: 'front' });
  assert.match(front, /data-mirrored="false"/);
});

test('语义运输文字不翻转，朴素镜像组带 transform 且镜像文字', () => {
  const semantic = renderScene({ model, viewId: 'back', strategy: 'semantic' });
  const naive = renderScene({ model, viewId: 'back', strategy: 'naive' });
  assert.doesNotMatch(semantic, /text-mirrored/);
  assert.match(naive, /naive-layer/);
  assert.match(naive, /matrix\(-1 0 0 1/);
});

test('未决菱形在无方向标记时仍输出', () => {
  const svg = renderScene({ model, viewId: 'back', strategy: 'semantic' });
  assert.match(svg, /glyph-pending/);
  assert.match(svg, /未决/);
});

test('视图翻转且符号偏置：箭头仍指向原连接侧', () => {
  const B1 = getBlock(model, 'B1');
  const biased = { ...B1, bias: { x: 18, y: -12 } };
  const placement = placeBlockSemantic(model, biased, 'back');
  // 箭头实指点不被偏置带走。
  assert.deepEqual(placement.arrowTip, [22, 22]);
  const verification = verifyAttachment(model, biased, 'back');
  assert.equal(verification.passed, true);
  // 偏置只移动基准线。
  assert.notDeepEqual(placement.refLine, placeBlockSemantic(model, B1, 'back').refLine);
});

test('操作者选中连接边放置示意后，新图块保留源接头与源边', () => {
  const block = buildBlockFromEdge(model, 'E4', 'square', null, null);
  assert.equal(block.edge, 'E4');
  assert.equal(block.joint, 'J2');
  assert.equal(block.orientationResolved, true);
  const withNew = { ...model, blocks: [...model.blocks, block] };
  const verification = verifyAttachment(withNew, block, 'back');
  assert.equal(verification.passed, true);
  assert.equal(verification.sourceEdgeId, 'E4');
});

test('验收朝向标记渲染在箭头连接点旁', () => {
  const svg = renderScene({ model, viewId: 'front', showBadges: true });
  assert.match(svg, /attach-dot/);
  assert.match(svg, /箭头侧 A/);
  const hidden = renderScene({ model, viewId: 'front', showBadges: false });
  assert.doesNotMatch(hidden, /attach-dot/);
});
