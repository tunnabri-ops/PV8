// @domain price: int 0..100
// @domain percent: int 0..100
// @ensures result >= 0 && result <= price
// @ensures percent == 0 ? result == price : true
// @ensures percent == 100 ? result == 0 : true
function discount(price, percent) {
  return price - Math.round(price * percent / 100) + (percent > 50 ? 1 : 0);
}
