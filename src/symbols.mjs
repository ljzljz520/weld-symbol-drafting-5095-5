// 自定义限定符号集。镜像视图中几何与符号分运，文字始终保持可读方向，
// 仅依据箭头侧（arrowSide: A/B/undecided）决定图形符号落在基准线的哪一侧。

export const ARROW_SIDE = { A: 'A', B: 'B', UNDECIDED: 'undecided' };

export const SYMBOL_SET = [
  { id: 'fillet', name: '角焊', description: '三角形角焊缝图形符号' },
  { id: 'vgroove', name: 'V 形坡口', description: 'V 形坡口焊缝图形符号' },
  { id: 'square', name: '方形坡口', description: '方形/直边坡口图形符号' },
  { id: 'undecided', name: '未决菱形', description: '观察侧未签定时保留的未决符号，供作者补证' }
];

const GLYPH_W = 18;
const GLYPH_H = 12;

export function hasSymbol(id) {
  return SYMBOL_SET.some((s) => s.id === id);
}

// 在基准线上按箭头侧布置图形符号，返回 <path>/<polygon> 字符串。
// refX/refY 为基准线中点，scaleK 控制大小。
export function buildGlyph(symbolId, arrowSide, refX, refY, scaleK = 1) {
  const w = GLYPH_W * scaleK;
  const h = GLYPH_H * scaleK;
  const below = arrowSide === ARROW_SIDE.A;
  const yOuter = below ? refY + h : refY - h;
  const yLine = refY;
  const x1 = refX - w / 2;
  const x2 = refX + w / 2;
  const pts = (points) => points.map((p) => p.join(',')).join(' ');

  switch (symbolId) {
    case 'fillet': {
      // 三角形，尖角朝基准线。
      const apex = below ? [refX, yLine] : [refX, yLine];
      return `<polygon class="glyph" points="${pts([[x1, yOuter], [x2, yOuter], apex])}"/>`;
    }
    case 'vgroove': {
      // V 形，开口朝外、尖点朝基准线。
      return `<path class="glyph" d="M ${x1} ${yOuter} L ${refX} ${yLine} L ${x2} ${yOuter}" fill="none"/>`;
    }
    case 'square': {
      const top = below ? yLine : yOuter;
      const bottom = below ? yOuter : yLine;
      return `<rect class="glyph" x="${x1}" y="${top}" width="${w}" height="${Math.abs(bottom - top)}"/>`;
    }
    case 'undecided': {
      // 菱形骑在基准线上，方向未决。
      const dy = h / 2;
      return `<polygon class="glyph glyph-pending" points="${pts([
        [refX, refY - dy],
        [refX + w / 2, refY],
        [refX, refY + dy],
        [refX - w / 2, refY]
      ])}"/>`;
    }
    default:
      throw new Error(`未知符号: ${symbolId}`);
  }
}

// 完整焊缝标注：基准线（双平行线）、图形符号、引线与箭头、未决菱形与文字注释。
// placement 由 projection.placeBlock 生成。
export function buildWeldingMarkup(placement) {
  const { arrowTip, refLine, symbol, arrowSide, note, orientationResolved, id, blockId } = placement;
  const [r1, r2] = refLine;
  const refY = r1[1];
  const refX = (r1[0] + r2[0]) / 2;
  const pieces = [];

  pieces.push(
    `<line class="ref-line" x1="${r1[0]}" y1="${refY}" x2="${r2[0]}" y2="${refY}"/>`
  );
  pieces.push(
    `<line class="ref-line ref-line-2" x1="${r1[0]}" y1="${refY - 5}" x2="${r2[0]}" y2="${refY - 5}"/>`
  );

  // 引线从基准线近端连到箭头实指点。
  const nearEnd = Math.abs(arrowTip[0] - r1[0]) <= Math.abs(arrowTip[0] - r2[0]) ? r1 : r2;
  pieces.push(
    `<line class="leader" x1="${nearEnd[0]}" y1="${refY}" x2="${arrowTip[0]}" y2="${arrowTip[1]}"/>`
  );
  pieces.push(buildArrowHead(arrowTip, nearEnd));

  if (orientationResolved) {
    pieces.push(buildGlyph(symbol, arrowSide, refX, refY));
  } else {
    // 去掉方向标记后保留未决符号。
    pieces.push(buildGlyph('undecided', ARROW_SIDE.UNDECIDED, refX, refY));
  }

  const textX = r2[0] + 8;
  pieces.push(
    `<text class="note-text" x="${textX}" y="${refY + 4}">${escapeXml(note ?? '')}</text>`
  );
  pieces.push(
    `<text class="block-tag" x="${r1[0] - 8}" y="${refY - 8}" text-anchor="end">${id || blockId}</text>`
  );

  return `<g class="weld-block" data-block-id="${blockId}" data-arrow-side="${arrowSide}">${pieces.join(
    ''
  )}</g>`;
}

export function buildArrowHead(tip, from) {
  const dx = tip[0] - from[0];
  const dy = tip[1] - from[1];
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const size = 9;
  const base = [tip[0] - ux * size, tip[1] - uy * size];
  const px = -uy;
  const py = ux;
  const p1 = [base[0] + px * size * 0.45, base[1] + py * size * 0.45];
  const p2 = [base[0] - px * size * 0.45, base[1] - py * size * 0.45];
  const pts = [tip, p1, p2].map((p) => p.join(',')).join(' ');
  return `<polygon class="arrow-head" points="${pts}"/>`;
}

function escapeXml(s) {
  return String(s)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
