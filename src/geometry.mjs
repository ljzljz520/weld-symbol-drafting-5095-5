// 2D 仿射变换与向量工具。矩阵均为 [a, b, c, d, e, f]，
// 表示 [x'] = [a c e][x]，即 x' = a*x + c*y + e；y' = b*x + d*y + f。
//        [y']   [b d f][y]

export const identity = () => [1, 0, 0, 1, 0, 0];

export const mirrorX = () => [-1, 0, 0, 1, 0, 0];

// 逆时针 90 度：(x,y) -> (-y,x)
export const rotate90 = () => [0, 1, -1, 0, 0, 0];

export function compose(...mats) {
  return mats.reduce((acc, m) => multiply(acc, m), identity());
}

export function multiply(m1, m2) {
  const [a, b, c, d, e, f] = m1;
  const [g, h, i, j, k, l] = m2;
  return [
    a * g + c * h,
    b * g + d * h,
    a * i + c * j,
    b * i + d * j,
    a * k + c * l + e,
    b * k + d * l + f
  ];
}

export function applyMatrix(m, p) {
  const [a, b, c, d, e, f] = m;
  const [x, y] = p;
  return [a * x + c * y + e, b * x + d * y + f];
}

// 方向向量只取线性部分，忽略平移。
export function applyDirection(m, v) {
  const [a, b, c, d] = m;
  const [x, y] = v;
  return [a * x + c * y, b * x + d * y];
}
export function determinant(m) {
  const [a, b, c, d] = m;
  return a * d - b * c;
}

export function invert(m) {
  const [a, b, c, d, e, f] = m;
  const det = determinant(m);
  const inv = 1 / det;
  return [
    d * inv,
    -b * inv,
    -c * inv,
    a * inv,
    (c * f - d * e) * inv,
    (b * e - a * f) * inv
  ];
}

export const add = (p, q) => [p[0] + q[0], p[1] + q[1]];
export const sub = (p, q) => [p[0] - q[0], p[1] - q[1]];
export const scale = (p, s) => [p[0] * s, p[1] * s];

export function distancePointToSegment(p, a, b) {
  const ab = sub(b, a);
  const ap = sub(p, a);
  const len2 = ab[0] ** 2 + ab[1] ** 2;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1]) / len2));
  const proj = add(a, scale(ab, t));
  return Math.hypot(p[0] - proj[0], p[1] - proj[1]);
}
