/** Synthetic catalogue for the demo shop. Prices are illustrative, not a price list. */
export interface SeedVariant {
  label: string;
  price: number;
  cost: number;
  /** Relative popularity, 1 (rare) to 10 (sells all day). */
  pop: number;
}
export interface SeedProduct {
  name: string;
  category: string;
  variants: SeedVariant[];
}

const v = (label: string, price: number, cost: number, pop: number): SeedVariant => ({
  label,
  price,
  cost,
  pop,
});

export const PRODUCTS: SeedProduct[] = [
  {
    name: 'Maize flour',
    category: 'Staples',
    variants: [v('1 kg', 90, 78, 8), v('2 kg', 175, 152, 10), v('5 kg', 420, 375, 3)],
  },
  {
    name: 'Wheat flour',
    category: 'Staples',
    variants: [v('1 kg', 130, 112, 4), v('2 kg', 255, 225, 5)],
  },
  {
    name: 'White sugar',
    category: 'Staples',
    variants: [v('1 kg', 190, 168, 9), v('2 kg', 375, 335, 4)],
  },
  {
    name: 'Pishori rice',
    category: 'Staples',
    variants: [v('1 kg', 220, 190, 6), v('2 kg', 430, 380, 4)],
  },
  {
    name: 'Cooking oil',
    category: 'Staples',
    variants: [v('500 ml', 175, 150, 6), v('1 L', 330, 290, 7), v('3 L', 950, 870, 2)],
  },
  { name: 'Table salt', category: 'Staples', variants: [v('500 g', 45, 34, 6)] },
  { name: 'Beans', category: 'Staples', variants: [v('1 kg', 210, 180, 4)] },
  { name: 'Green grams (ndengu)', category: 'Staples', variants: [v('1 kg', 240, 205, 3)] },
  { name: 'Spaghetti', category: 'Staples', variants: [v('400 g', 110, 92, 5)] },
  { name: 'Whole maize (githeri mix)', category: 'Staples', variants: [v('1 kg', 130, 108, 3)] },
  {
    name: 'Fresh milk',
    category: 'Dairy & bakery',
    variants: [v('500 ml', 65, 56, 10), v('1 L', 125, 108, 8)],
  },
  {
    name: 'Long-life milk',
    category: 'Dairy & bakery',
    variants: [v('500 ml', 70, 60, 6), v('1 L', 135, 118, 6)],
  },
  {
    name: 'Sliced bread',
    category: 'Dairy & bakery',
    variants: [v('400 g', 65, 55, 9), v('800 g', 125, 108, 5)],
  },
  {
    name: 'Eggs',
    category: 'Dairy & bakery',
    variants: [v('Tray of 30', 520, 470, 4), v('Half tray (15)', 270, 240, 3)],
  },
  {
    name: 'Margarine',
    category: 'Dairy & bakery',
    variants: [v('250 g', 120, 100, 4), v('500 g', 225, 195, 2)],
  },
  {
    name: 'Yoghurt',
    category: 'Dairy & bakery',
    variants: [v('250 ml', 85, 70, 4), v('500 ml', 150, 128, 3)],
  },
  {
    name: 'Tea leaves',
    category: 'Beverages',
    variants: [v('100 g', 70, 58, 6), v('250 g', 165, 142, 6), v('500 g', 320, 285, 3)],
  },
  { name: 'Instant coffee', category: 'Beverages', variants: [v('50 g', 180, 155, 2)] },
  {
    name: 'Soda',
    category: 'Beverages',
    variants: [v('500 ml', 60, 48, 8), v('2 L', 190, 165, 4)],
  },
  { name: 'Fruit juice', category: 'Beverages', variants: [v('1 L', 220, 190, 3)] },
  {
    name: 'Drinking water',
    category: 'Beverages',
    variants: [v('500 ml', 40, 30, 7), v('1.5 L', 80, 64, 5), v('5 L', 190, 165, 2)],
  },
  { name: 'Drinking chocolate', category: 'Beverages', variants: [v('200 g', 260, 225, 2)] },
  { name: 'Tomatoes', category: 'Fresh produce', variants: [v('1 kg', 120, 90, 9)] },
  { name: 'Onions', category: 'Fresh produce', variants: [v('1 kg', 110, 85, 8)] },
  { name: 'Potatoes', category: 'Fresh produce', variants: [v('1 kg', 90, 68, 6)] },
  { name: 'Kale (sukuma wiki)', category: 'Fresh produce', variants: [v('Bunch', 30, 20, 9)] },
  { name: 'Bananas', category: 'Fresh produce', variants: [v('Bunch of 6', 80, 60, 5)] },
  { name: 'Avocados', category: 'Fresh produce', variants: [v('Each', 30, 20, 5)] },
  { name: 'Carrots', category: 'Fresh produce', variants: [v('1 kg', 100, 75, 4)] },
  { name: 'Cabbage', category: 'Fresh produce', variants: [v('Medium head', 70, 50, 5)] },
  { name: 'Lemons', category: 'Fresh produce', variants: [v('Pack of 5', 50, 35, 2)] },
  { name: 'Garlic and ginger', category: 'Fresh produce', variants: [v('100 g', 60, 42, 3)] },
  {
    name: 'Bar soap',
    category: 'Household',
    variants: [v('Single bar', 85, 68, 6), v('Pack of 3', 240, 205, 3)],
  },
  {
    name: 'Washing powder',
    category: 'Household',
    variants: [v('500 g', 150, 125, 5), v('1 kg', 280, 245, 4)],
  },
  { name: 'Dishwashing liquid', category: 'Household', variants: [v('500 ml', 160, 135, 3)] },
  { name: 'Bleach', category: 'Household', variants: [v('750 ml', 140, 115, 2)] },
  {
    name: 'Toilet paper',
    category: 'Household',
    variants: [v('4 rolls', 120, 98, 6), v('10 rolls', 285, 250, 3)],
  },
  { name: 'Facial tissue', category: 'Household', variants: [v('Box', 90, 72, 2)] },
  { name: 'Matchbox', category: 'Household', variants: [v('Pack of 10', 50, 38, 3)] },
  {
    name: 'Charcoal',
    category: 'Household',
    variants: [v('Tin', 90, 68, 4), v('Sack', 1100, 950, 1)],
  },
  { name: 'Aluminium foil', category: 'Household', variants: [v('Roll', 210, 175, 1)] },
  { name: 'Candles', category: 'Household', variants: [v('Pack of 6', 130, 105, 2)] },
  {
    name: 'Toothpaste',
    category: 'Personal care',
    variants: [v('75 ml', 150, 125, 4), v('140 ml', 260, 225, 2)],
  },
  { name: 'Body lotion', category: 'Personal care', variants: [v('200 ml', 280, 235, 2)] },
  {
    name: 'Sanitary pads',
    category: 'Personal care',
    variants: [v('Pack of 8', 90, 70, 5), v('Pack of 16', 170, 142, 3)],
  },
  {
    name: 'Nappies',
    category: 'Personal care',
    variants: [v('Small pack', 650, 570, 2), v('Medium pack', 780, 690, 2)],
  },
  { name: 'Roll-on deodorant', category: 'Personal care', variants: [v('50 ml', 160, 130, 2)] },
  { name: 'Petroleum jelly', category: 'Personal care', variants: [v('100 g', 110, 90, 3)] },
  { name: 'Digestive biscuits', category: 'Snacks', variants: [v('Pack', 85, 68, 6)] },
  { name: 'Crisps', category: 'Snacks', variants: [v('50 g', 50, 38, 6), v('150 g', 140, 115, 3)] },
  { name: 'Chocolate bar', category: 'Snacks', variants: [v('40 g', 70, 55, 4)] },
  { name: 'Peanuts', category: 'Snacks', variants: [v('200 g', 100, 78, 3)] },
  { name: 'Mandazi mix', category: 'Snacks', variants: [v('500 g', 120, 98, 2)] },
  { name: 'Bottled tomato sauce', category: 'Pantry', variants: [v('400 g', 175, 148, 3)] },
  { name: 'Royco cubes (stock)', category: 'Pantry', variants: [v('Pack of 10', 100, 82, 5)] },
  { name: 'Baking powder', category: 'Pantry', variants: [v('100 g', 70, 54, 2)] },
  { name: 'Curry powder', category: 'Pantry', variants: [v('100 g', 95, 76, 3)] },
  { name: 'Peanut butter', category: 'Pantry', variants: [v('400 g', 280, 240, 2)] },
  { name: 'Honey', category: 'Pantry', variants: [v('500 g', 450, 385, 1)] },
  { name: 'Batteries AA', category: 'Other', variants: [v('Pack of 4', 160, 130, 2)] },
  { name: 'LED bulb', category: 'Other', variants: [v('9 W', 220, 180, 1)] },
  { name: 'Exercise book', category: 'Other', variants: [v('96 pages', 50, 38, 3)] },
];

const FIRST = [
  'Wanjiku',
  'Achieng',
  'Mwende',
  'Atieno',
  'Njeri',
  'Naliaka',
  'Chebet',
  'Zawadi',
  'Amani',
  'Halima',
  'Kamau',
  'Otieno',
  'Mutua',
  'Kiprop',
  'Barasa',
  'Juma',
  'Maina',
  'Omondi',
  'Kariuki',
  'Wafula',
  'Akinyi',
  'Nyambura',
  'Kemunto',
  'Wairimu',
  'Makena',
  'Kibet',
  'Ochieng',
  'Mwangi',
  'Karanja',
  'Simiyu',
];
const LAST = [
  'Mwangi',
  'Otieno',
  'Wekesa',
  'Kamau',
  'Njoroge',
  'Odhiambo',
  'Mutiso',
  'Chepkoech',
  'Hassan',
  'Korir',
  'Wanyama',
  'Kimani',
  'Achola',
  'Mburu',
  'Nyaga',
  'Okoth',
  'Rotich',
  'Ndegwa',
  'Kilonzo',
  'Mohamed',
];

/** 72 clearly synthetic customers with phone numbers in the fake 0700 000 xxx range. */
export function makeCustomers(count = 72): { name: string; phone: string }[] {
  const out: { name: string; phone: string }[] = [];
  for (let i = 0; i < count; i++) {
    const first = FIRST[i % FIRST.length] as string;
    const last = LAST[(i * 7 + Math.floor(i / FIRST.length) * 3) % LAST.length] as string;
    out.push({ name: `${first} ${last}`, phone: `254700000${String(i + 101).padStart(3, '0')}` });
  }
  return out;
}

export const ADDRESSES = [
  'Mwangaza Estate, Block C, Flat 4',
  'Sunrise Court, House 12',
  'Acacia Gardens, Gate B',
  'Jua Kali Road, next to the chemist',
  'Baraka Apartments, 3rd floor',
  'Tumaini Close, House 7',
  'Green Valley, Plot 22',
  'Riverside Lane, Gate 3',
  'Umoja Heights, Flat 9',
  'Maisha Court, Block A',
];

export const STAFF = [
  { username: 'amina', name: 'Amina Otieno', role: 'owner' as const },
  { username: 'brian', name: 'Brian Mwangi', role: 'cashier' as const },
  { username: 'faith', name: 'Faith Njeri', role: 'cashier' as const },
  { username: 'chege', name: 'Chege Kamau', role: 'packer' as const },
];
