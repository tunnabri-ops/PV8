// @domain a: int -10..10
// @domain b: int -10..10
// @ensures result >= a || result >= b
function larger(a, b) {
  return a > b ? a : b;
}
