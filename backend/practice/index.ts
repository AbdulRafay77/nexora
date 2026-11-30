interface Product {
  id: number;
  name: string;
  priceMinor: number;
  stock: number;
}

const product: Product = {
  id: 1,
  name: "Wireless Mouse",
  priceMinor: 250000,
  stock: 10
};

function isAvailable(product: Product): boolean {
  return product.stock > 0;
}

console.log(product);
console.log(isAvailable(product));


function getPriceInRupees(product: Product): number {
  return product.priceMinor / 100;
}
console.log(getPriceInRupees(product));

function calculateOrderTotal(product: Product, quantity: number) : number {
  return product.priceMinor * quantity;
}
console.log(calculateOrderTotal(product, 3));

function hasEnoughStock(product: Product, quantity: number): boolean {
  return product.stock >= quantity;
}
console.log(hasEnoughStock(product, 5));
console.log(hasEnoughStock(product, 15));