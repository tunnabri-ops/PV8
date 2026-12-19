// @domain x: int -12..12
// @domain lo: int -6..6
// @domain hi: int -6..6
// @requires lo <= hi
// @ensures result >= lo && result <= hi
// @ensures x < lo ? result == lo : x > hi ? result == hi : result == x
function clamp(x, lo, hi) {
  if (x < lo) return lo;
  if (x > hi) return hi;
  return x;
}
